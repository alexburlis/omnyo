import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { experimental_matchesShortcutKey as matchesShortcutKey } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import { cn } from "@/lib/utils";
import type {
  WorkItem,
  WorkStage,
  WorkWindowDays,
} from "../../shared/work-contract";
import {
  WORK_COPY,
  emptyLaneLabel,
  noDeploySourceNote,
  stageLabel,
} from "./copy";
import { WORK_OUTLINE_SOLID_CLASS } from "./focus";
import { WorkGroupHeader } from "./group-header";
import { bareShortcutAllowed } from "./keys";
import { WorkMoveMenu, type WorkItemMenuActions } from "./menu";
import {
  acceptsDrop,
  initialNarrowStage,
  laneSummary,
  moveDecision,
  moveGridFocus,
  moveGroupedFocus,
  settledStage,
  type FocusKey,
  type LaneEntries,
  type PaneMode,
  type WorkDensity,
  type WorkGroup,
  type WorkLane,
} from "./model";
import {
  LANES_GUTTER_CLASS,
  LANES_GUTTER_WIDTH,
  LANE_MIN_WIDTH,
  TRAILING_CLASS,
  TRAILING_WIDTH,
  WorkRail,
  WorkStageTabs,
  laneColumns,
  stageDomIds,
  type HiddenStagesControl,
  type RailLiveControls,
} from "./rail";
import {
  ENTRY_ATTRIBUTE,
  entryIdOf,
  laneIds,
  useRovingFocus,
  type FocusRequest,
  type RovingLane,
} from "./roving";
import { useAttachedHandle } from "./scroll-handle";
import {
  WORK_DRAG_TYPE,
  WORK_LANE_CONTAINER_CLASS,
  WORK_LANE_WELL_CLASS,
  WorkSlip,
  WorkSlipSkeleton,
} from "./slip";

export const LANE_PAGE_SIZE = 40;

const FOCUS_KEYS: Record<string, FocusKey> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
};

const SINGLE_STAGE_GRID = {
  gridTemplateColumns: "repeat(auto-fill, minmax(264px, 1fr))",
};

/** The saved-scroll key for a grouped board, where the page scrolls instead of each lane. */
export const PAGE_SCROLL = "page";

export interface BoardDeploy {
  /** Projects in scope without a deploy source, named in the Merged footer. */
  missingNames: readonly string[];
  /** The scoped project has no deploy source: the Live lane says so. */
  scopedWithoutSource: boolean;
  canConfigure: boolean;
  onConnect: () => void;
}

export interface WorkBoardGroup {
  group: WorkGroup;
  lanes: WorkLane[];
}

/**
 * Where the board stood: horizontal offset, each lane's or the page's vertical
 * offset, the narrow tab, and how many items each lane had expanded to.
 */
export interface WorkScrollSnapshot {
  left: number;
  tops: Record<string, number>;
  stage: WorkStage | null;
  shown: Record<string, number>;
}

export interface WorkScrollHandle {
  capture: () => WorkScrollSnapshot;
  restore: (snapshot: WorkScrollSnapshot) => void;
}

export interface WorkBoardProps {
  lanes: WorkLane[];
  /** Grouped lanes when Group by is set; the rail still counts `lanes`. */
  groups: WorkBoardGroup[] | null;
  loading: boolean;
  /** No ledger has arrived, so the rail hides counts and signals. */
  countsUnknown: boolean;
  mode: PaneMode;
  singleStage: boolean;
  density: WorkDensity;
  now: number;
  selectedKey: string | null;
  idBase: string;
  windowDays: WorkWindowDays;
  hiddenStages: HiddenStagesControl | null;
  currentUserId: string | null;
  live: RailLiveControls;
  deploy: BoardDeploy;
  actions: WorkItemMenuActions;
  onActivate: (item: WorkItem, taskPage: boolean) => void;
  notice?: ReactNode;
  empty?: ReactNode;
  hidden?: boolean;
  focusRequest: FocusRequest | null;
  handleRef?: RefObject<WorkScrollHandle | null>;
}

const moreId = (scope: string) => `more:${scope}`;

const LIVE_CONNECT_ID = "connect:live";

const MERGED_CONNECT_ID = "connect:merged";

interface LaneView {
  lane: WorkLane;
  /** The lane's key for paging and scroll: its stage, or `group|stage` on a grouped board. */
  scope: string;
  visible: WorkItem[];
  hasMore: boolean;
  ghost: boolean;
  footer: boolean;
  roving: RovingLane;
}

interface GroupView {
  group: WorkGroup | null;
  views: LaneView[];
}

const entries = (view: LaneView): LaneEntries => ({
  slips: view.roving.slipIds.length,
  trailing: view.roving.controlIds.length,
});

export function WorkBoard({
  lanes,
  groups,
  loading,
  countsUnknown,
  mode,
  singleStage,
  density,
  now,
  selectedKey,
  idBase,
  windowDays,
  hiddenStages,
  currentUserId,
  live,
  deploy,
  actions,
  onActivate,
  notice,
  empty,
  hidden = false,
  focusRequest,
  handleRef,
}: WorkBoardProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const railScrollRef = useRef<HTMLDivElement>(null);
  const lanesScrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollers = useRef(new Map<string, HTMLDivElement>());
  const savedLeft = useRef(0);
  const savedTops = useRef(new Map<string, number>());
  const lastFocusedRef = useRef<string | null>(null);
  const coarse = usePointerCoarse();
  const [shown, setShown] = useState<Partial<Record<string, number>>>({});
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const expansionPending = useRef(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overScope, setOverScope] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [narrowChoice, setNarrowChoice] = useState<WorkStage | null>(null);
  const narrow = mode === "narrow";
  const grouped = groups !== null;

  const itemsById = useMemo(
    () =>
      new Map(
        lanes.flatMap((lane) => lane.items.map((item) => [item.id, item])),
      ),
    [lanes],
  );

  const laneView = (
    lane: WorkLane,
    groupKey: string | null,
    first: boolean,
  ): LaneView => {
    const scope = groupKey === null ? lane.stage : `${groupKey}|${lane.stage}`;
    const limit = shown[scope] ?? LANE_PAGE_SIZE;
    const visible = loading ? [] : lane.items.slice(0, limit);
    const hasMore = !loading && lane.items.length > limit;

    // INVARIANT: on a grouped board the deploy notes appear once, in the first group.
    const ghost =
      first && !loading && lane.stage === "live" && deploy.scopedWithoutSource;

    const footer =
      first &&
      !loading &&
      lane.stage === "merged" &&
      deploy.missingNames.length > 0;

    return {
      lane,
      scope,
      visible,
      hasMore,
      ghost,
      footer,
      roving: {
        stage: lane.stage,
        slipIds: visible.map((item) => item.id),
        controlIds: [
          ...(hasMore ? [moreId(scope)] : []),
          ...(ghost && deploy.canConfigure ? [LIVE_CONNECT_ID] : []),
          ...(footer && deploy.canConfigure ? [MERGED_CONNECT_ID] : []),
        ],
      },
    };
  };

  const groupViews: GroupView[] =
    groups === null
      ? [
          {
            group: null,
            views: lanes.map((lane) => laneView(lane, null, true)),
          },
        ]
      : groups.map(({ group, lanes: groupLanes }, index) => ({
          group,
          views: groupLanes.map((lane) =>
            laneView(lane, group.key, index === 0),
          ),
        }));

  const views = groupViews.flatMap((entry) => entry.views);

  const derivedNarrow = initialNarrowStage(
    lanes,
    selectedKey,
    lastFocusedRef.current,
  );

  const narrowStage =
    narrowChoice !== null && lanes.some((lane) => lane.stage === narrowChoice)
      ? narrowChoice
      : derivedNarrow;

  useLayoutEffect(() => {
    if (!narrow) {
      if (narrowChoice !== null) setNarrowChoice(null);

      return;
    }

    // INVARIANT: before the first ledger every lane is empty, so a choice made then would pin the first lane.
    if (narrowChoice === null && derivedNarrow !== null && !countsUnknown)
      setNarrowChoice(derivedNarrow);
  }, [narrow, narrowChoice, derivedNarrow, countsUnknown]);

  const renderedGroups: GroupView[] = groupViews
    .map((entry) => ({
      ...entry,
      views: narrow
        ? entry.views.filter((view) => view.lane.stage === narrowStage)
        : entry.views,
    }))
    .filter(
      (entry) =>
        !grouped ||
        !narrow ||
        entry.views.some((view) => view.lane.items.length > 0),
    );

  const rendered = renderedGroups.flatMap((entry) => entry.views);

  const applyScroll = () => {
    const scroller = lanesScrollRef.current;

    if (scroller && scroller.scrollLeft !== savedLeft.current) {
      scroller.scrollLeft = savedLeft.current;

      if (railScrollRef.current)
        railScrollRef.current.scrollLeft = savedLeft.current;
    }

    for (const [key, element] of scrollers.current) {
      const top = savedTops.current.get(key) ?? 0;

      if (element.scrollTop !== top) element.scrollTop = top;
    }
  };

  // INVARIANT: scroll positions are restored before the roving hook restores focus.
  useLayoutEffect(() => {
    if (hidden) return;
    applyScroll();
    // oxlint-disable-next-line react/exhaustive-deps
  }, [hidden]);

  // INVARIANT: a restored lane is expanded first, so an offset past the first page is reachable when it is applied.
  useLayoutEffect(() => {
    if (!expansionPending.current || hidden) return;
    expansionPending.current = false;
    applyScroll();
    // oxlint-disable-next-line react/exhaustive-deps
  }, [shown, hidden]);

  useAttachedHandle(handleRef, {
    capture: () => ({
      left: savedLeft.current,
      tops: Object.fromEntries(savedTops.current),
      stage: narrow ? narrowStage : null,
      shown: Object.fromEntries(
        Object.entries(shownRef.current).filter(
          (entry): entry is [string, number] => entry[1] !== undefined,
        ),
      ),
    }),
    restore: (snapshot) => {
      savedLeft.current = snapshot.left;
      savedTops.current = new Map(Object.entries(snapshot.tops));
      expansionPending.current = true;
      setShown(snapshot.shown);

      if (
        narrow &&
        snapshot.stage !== null &&
        lanes.some((lane) => lane.stage === snapshot.stage)
      )
        setNarrowChoice(snapshot.stage);

      if (!hidden) applyScroll();
    },
  });

  /** Registers a vertical scroller and puts back the offset saved for it. */
  const scroller = (key: string) => (element: HTMLDivElement | null) => {
    if (!element) {
      scrollers.current.delete(key);

      return;
    }

    scrollers.current.set(key, element);
    const top = savedTops.current.get(key);

    if (top !== undefined && element.scrollTop !== top) element.scrollTop = top;
  };

  // INVARIANT: a hidden board reports every scroller at its start, which is not where the reader left it.
  const saveTop = (key: string) => (event: { currentTarget: HTMLElement }) => {
    if (!hidden) savedTops.current.set(key, event.currentTarget.scrollTop);
  };

  const roving = useRovingFocus({
    rootRef,
    lanes: rendered.map((view) => view.roving),
    hidden,
    request: focusRequest,
    onMissing: (id) => {
      if (!narrow) return false;
      const holder = views.find((view) => laneIds(view.roving).includes(id));
      const stage = holder?.lane.stage ?? itemsById.get(id)?.stage;

      if (stage === undefined) return false;
      setNarrowChoice(stage);

      return true;
    },
    railCell: (stage) =>
      rootRef.current?.querySelector<HTMLElement>(
        `[data-work-rail-cell="${stage}"]`,
      ) ?? null,
  });

  if (roving.focusedId !== null) lastFocusedRef.current = roving.focusedId;

  useEffect(() => {
    if (dragId === null) return;

    const clear = () => {
      setDragId(null);
      setOverScope(null);
    };

    window.addEventListener("dragend", clear, true);
    window.addEventListener("drop", clear, true);

    return () => {
      window.removeEventListener("dragend", clear, true);
      window.removeEventListener("drop", clear, true);
    };
  }, [dragId]);

  const menuActions: WorkItemMenuActions = {
    ...actions,
    onMove: (item, stage) => {
      if (narrow && moveDecision(item, stage).kind === "move")
        setNarrowChoice(stage);
      actions.onMove(item, stage);
    },
  };

  const dragItem = dragId === null ? undefined : itemsById.get(dragId);

  const laneDrop = (view: LaneView) => {
    const { stage } = view.lane;

    return {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        const types = Array.from(event.dataTransfer.types ?? []);

        if (dragItem === undefined && !types.includes(WORK_DRAG_TYPE)) return;

        if (
          !acceptsDrop(stage) ||
          (dragItem !== undefined &&
            moveDecision(dragItem, stage).kind !== "move")
        )
          return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";

        if (overScope !== view.scope) setOverScope(view.scope);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setOverScope((current) => (current === view.scope ? null : current));
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        setOverScope(null);
        setDragId(null);

        if (!acceptsDrop(stage)) return;
        const item = itemsById.get(event.dataTransfer.getData(WORK_DRAG_TYPE));

        if (item) actions.onMove(item, stage);
      },
    };
  };

  const locate = (source: readonly GroupView[], id: string) => {
    for (const [group, entry] of source.entries())
      for (const [lane, view] of entry.views.entries()) {
        const index = laneIds(view.roving).indexOf(id);

        if (index !== -1) return { group, lane, index, view };
      }

    return null;
  };

  const focusKeyMove = (id: string, key: FocusKey) => {
    const source = narrow ? groupViews : renderedGroups;
    const from = locate(source, id);

    if (from === null) return;
    let index = from.index;

    if (singleStage) {
      const grid = gridRef.current;

      const columns = grid
        ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean)
            .length || 1
        : 1;

      const next = moveGridFocus(entries(from.view), from.index, key, columns);
      const ids = laneIds(from.view.roving);

      if (next !== from.index || (key !== "up" && key !== "down")) {
        const target = ids[next];

        if (target !== undefined) roving.focusEntry(target);

        return;
      }

      if (!grouped) return;
      // INVARIANT: a grid's top or bottom row hands up and down to the neighbouring group.
      index = key === "up" ? 0 : ids.length - 1;
    }

    const next = moveGroupedFocus(
      source.map((entry) => entry.views.map(entries)),
      { group: from.group, lane: from.lane, index },
      key,
    );

    const targetView = source[next.group]?.views[next.lane];
    const target = targetView ? laneIds(targetView.roving)[next.index] : null;

    if (!targetView || target === undefined || target === null) return;

    if (narrow && targetView.lane.stage !== narrowStage)
      setNarrowChoice(targetView.lane.stage);
    roving.focusEntry(target);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const id = entryIdOf(rootRef.current, event.target);

    if (id === null) return;
    const item = itemsById.get(id);

    const onSlip =
      item !== undefined &&
      event.target instanceof HTMLElement &&
      event.target.getAttribute(ENTRY_ATTRIBUTE) === id;

    if (onSlip && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();

      if (event.repeat) return;
      onActivate(
        item,
        event.key === "Enter" && (event.metaKey || event.ctrlKey),
      );

      return;
    }

    if (
      onSlip &&
      bareShortcutAllowed(event) &&
      matchesShortcutKey(event, "m")
    ) {
      event.preventDefault();
      setMenuId(item.id);

      return;
    }

    const key = FOCUS_KEYS[event.key];

    if (key === undefined || event.altKey || event.metaKey || event.ctrlKey)
      return;
    event.preventDefault();
    focusKeyMove(id, key);
  };

  const stages = lanes.map((lane) => lane.stage);

  const control = (id: string) => ({
    ref: roving.register(id),
    tabIndex: roving.tabbableId === id ? 0 : -1,
    [ENTRY_ATTRIBUTE]: id,
  });

  const laneBody = (view: LaneView, grid: boolean) => {
    const { lane } = view;
    const settled = settledStage(lane.stage);

    const gap = settled
      ? "gap-x-1.5"
      : density === "compact"
        ? "gap-1"
        : "gap-1.5";

    /** Finished work lies on the page itself, its first line level with the cards beside it. */
    const well = settled ? "p-1.5 pt-[9px]" : WORK_LANE_WELL_CLASS;

    if (loading)
      return (
        <div className={cn("flex flex-col", gap, well)}>
          {[0, 1, 2].map((index) => (
            <WorkSlipSkeleton
              key={index}
              density={density}
              stage={lane.stage}
            />
          ))}
        </div>
      );

    return (
      <div className={well} data-work-lane-well={settled ? undefined : ""}>
        {view.visible.length > 0 ? (
          <div
            ref={grid ? gridRef : undefined}
            className={cn(grid ? "grid" : "flex flex-col", gap)}
            style={grid ? SINGLE_STAGE_GRID : undefined}
          >
            {view.visible.map((item) => (
              <WorkSlip
                key={item.id}
                item={item}
                now={now}
                density={density}
                currentUserId={currentUserId}
                selected={selectedKey === item.key}
                tabbable={roving.tabbableId === item.id}
                draggable={!coarse}
                dragging={dragId === item.id}
                anyDragging={dragId !== null}
                entryRef={roving.register(item.id)}
                actions={menuActions}
                onActivate={onActivate}
                onDragStart={(dragged) => setDragId(dragged.id)}
                onDragEnd={() => {
                  setDragId(null);
                  setOverScope(null);
                }}
                onMenuClosed={(closed) => roving.focusEntry(closed.id)}
              >
                {menuId === item.id ? (
                  <WorkMoveMenu
                    item={item}
                    actions={menuActions}
                    onClose={() => setMenuId(null)}
                    onClosed={() => roving.focusEntry(item.id)}
                  />
                ) : null}
              </WorkSlip>
            ))}
          </div>
        ) : view.ghost ? null : (
          <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
            {emptyLaneLabel(lane.stage, windowDays)}
          </p>
        )}
        {view.ghost ? (
          <div className="px-2.5 py-1.5 text-xs text-muted-foreground">
            <p>{WORK_COPY.ghostLive}</p>
            {deploy.canConfigure ? (
              <Button
                type="button"
                size="xs"
                variant="soft"
                className={cn("mt-2", WORK_OUTLINE_SOLID_CLASS)}
                onClick={deploy.onConnect}
                {...control(LIVE_CONNECT_ID)}
              >
                {WORK_COPY.connect}
              </Button>
            ) : (
              <p className="mt-1">{WORK_COPY.askOwnerDeploySource}</p>
            )}
          </div>
        ) : null}
        {view.hasMore ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className={cn(
              "mt-1.5 text-muted-foreground",
              WORK_OUTLINE_SOLID_CLASS,
            )}
            onClick={() => {
              const revealed = lane.items[view.visible.length];

              setShown((current) => ({
                ...current,
                [view.scope]:
                  (current[view.scope] ?? LANE_PAGE_SIZE) + LANE_PAGE_SIZE,
              }));

              if (revealed) roving.queueFocus(revealed.id);
            }}
            {...control(moreId(view.scope))}
          >
            {WORK_COPY.showMore}
          </Button>
        ) : null}
      </div>
    );
  };

  const footer = (view: LaneView, inset = "px-4") =>
    view.footer ? (
      <footer
        className={cn(
          "shrink-0 pb-3.5 pt-3 text-xs text-muted-foreground",
          inset,
        )}
      >
        <p>{noDeploySourceNote([...deploy.missingNames])}</p>
        {deploy.canConfigure ? (
          <Button
            type="button"
            size="xs"
            variant="soft"
            className={cn("mt-2", WORK_OUTLINE_SOLID_CLASS)}
            onClick={deploy.onConnect}
            {...control(MERGED_CONNECT_ID)}
          >
            {WORK_COPY.connectDeploySource}
          </Button>
        ) : (
          <p className="mt-1">{WORK_COPY.askOwnerDeploySource}</p>
        )}
      </footer>
    ) : null;

  const laneClass = (view: LaneView) =>
    cn(
      overScope === view.scope && "bg-state-hover ring-1 ring-inset ring-ring",
      view.lane.stage === "live" && dragId !== null && "opacity-60",
    );

  const describedBy = (lane: WorkLane) =>
    !grouped && laneSummary(lane.items).signals.length > 0 && !loading
      ? stageDomIds(idBase, lane.stage).description
      : undefined;

  const laneLabel = (view: LaneView, group: WorkGroup | null) =>
    group === null
      ? stageLabel(view.lane.stage, windowDays)
      : `${group.label}, ${stageLabel(view.lane.stage, windowDays)}`;

  const groupCount = (entry: GroupView) =>
    entry.views.reduce((sum, view) => sum + view.lane.items.length, 0);

  const keysId = `${idBase}-keys`;

  const composite = {
    role: "group" as const,
    "aria-label": WORK_COPY.boardLabel,
    "aria-describedby": keysId,
    "aria-busy": loading || undefined,
    onKeyDown,
  };

  const narrowIds =
    narrowStage === null ? null : stageDomIds(idBase, narrowStage);

  const tabpanel = narrow
    ? {
        role: "tabpanel" as const,
        id: narrowIds?.panel,
        "aria-labelledby": narrowIds?.tab,
      }
    : {};

  let lanesArea: ReactNode;

  if (empty) {
    lanesArea = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto">
        {empty}
      </div>
    );
  } else if (grouped && (narrow || singleStage)) {
    lanesArea = (
      <div {...composite} className="flex min-h-0 flex-1 flex-col">
        <div
          {...tabpanel}
          ref={scroller(PAGE_SCROLL)}
          onScroll={saveTop(PAGE_SCROLL)}
          className="relative min-h-0 flex-1 overflow-y-auto pb-2"
          data-work-lanes=""
        >
          {renderedGroups.length === 0 && narrowStage !== null ? (
            <p className="px-3 pt-3 text-xs text-subtle-foreground">
              {emptyLaneLabel(narrowStage, windowDays)}
            </p>
          ) : null}
          {renderedGroups.map((entry) => {
            const group = entry.group;
            const headerId = `${idBase}-group-${group?.key ?? ""}`;

            return group === null ? null : (
              <section
                key={group.key}
                aria-labelledby={headerId}
                data-work-group={group.key}
                className="border-b border-border-hairline last:border-b-0"
              >
                <WorkGroupHeader
                  group={group}
                  count={groupCount(entry)}
                  now={now}
                  id={headerId}
                  className="px-3 pt-1"
                />
                {entry.views.map((view) => (
                  <section
                    key={view.scope}
                    aria-label={laneLabel(view, group)}
                    data-work-lane={view.lane.stage}
                    className={cn(
                      "px-2 pb-2",
                      !singleStage && WORK_LANE_CONTAINER_CLASS,
                      laneClass(view),
                    )}
                    {...(narrow ? {} : laneDrop(view))}
                  >
                    {laneBody(view, singleStage)}
                    {footer(view)}
                  </section>
                ))}
              </section>
            );
          })}
        </div>
      </div>
    );
  } else if (grouped) {
    const columns = laneColumns(stages, hiddenStages !== null, false);

    const minWidth =
      LANES_GUTTER_WIDTH +
      lanes.length * LANE_MIN_WIDTH +
      (hiddenStages ? TRAILING_WIDTH : 0);

    lanesArea = (
      <div
        ref={(element) => {
          lanesScrollRef.current = element;
          scroller(PAGE_SCROLL)(element);
        }}
        onScroll={(event) => {
          if (hidden) return;
          savedLeft.current = event.currentTarget.scrollLeft;
          savedTops.current.set(PAGE_SCROLL, event.currentTarget.scrollTop);

          if (railScrollRef.current)
            railScrollRef.current.scrollLeft = event.currentTarget.scrollLeft;
        }}
        className="relative min-h-0 flex-1 overflow-auto"
        data-work-lanes=""
      >
        <div {...composite} style={{ minWidth: `max(100%, ${minWidth}px)` }}>
          {renderedGroups.map((entry) => {
            const group = entry.group;
            const headerId = `${idBase}-group-${group?.key ?? ""}`;

            return group === null ? null : (
              <section
                key={group.key}
                aria-labelledby={headerId}
                data-work-group={group.key}
                className="border-b border-border-hairline"
              >
                <WorkGroupHeader
                  group={group}
                  count={groupCount(entry)}
                  now={now}
                  id={headerId}
                  className="sticky left-0 w-fit max-w-full px-3"
                />
                <div
                  className={cn("grid w-full", LANES_GUTTER_CLASS)}
                  style={columns}
                >
                  {entry.views.map((view) => (
                    <div
                      key={view.scope}
                      className={cn(
                        "flex min-w-0 flex-col",
                        WORK_LANE_CONTAINER_CLASS,
                      )}
                      data-work-lane-container=""
                    >
                      <section
                        aria-label={laneLabel(view, group)}
                        data-work-lane={view.lane.stage}
                        className={cn(
                          "mx-1 mb-2 flex min-w-0 flex-1 flex-col rounded-xl",
                          laneClass(view),
                        )}
                        {...laneDrop(view)}
                      >
                        {laneBody(view, false)}
                        {footer(view)}
                      </section>
                    </div>
                  ))}
                  {hiddenStages ? (
                    <div aria-hidden="true" className={TRAILING_CLASS} />
                  ) : null}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    );
  } else if (narrow || singleStage) {
    const view = rendered[0];

    lanesArea = view ? (
      <div {...composite} className="flex min-h-0 flex-1 flex-col">
        <section
          {...(narrow
            ? tabpanel
            : { "aria-label": stageLabel(view.lane.stage, windowDays) })}
          aria-describedby={describedBy(view.lane)}
          data-work-lane={view.lane.stage}
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            !singleStage && WORK_LANE_CONTAINER_CLASS,
            laneClass(view),
          )}
          {...(narrow ? {} : laneDrop(view))}
        >
          <div
            ref={scroller(view.scope)}
            onScroll={saveTop(view.scope)}
            className={cn(
              "relative min-h-0 flex-1 overflow-y-auto px-2 pb-2",
              narrow && "pt-2",
            )}
          >
            {laneBody(view, singleStage)}
          </div>
          {footer(view, "px-6")}
        </section>
      </div>
    ) : null;
  } else {
    lanesArea = (
      <div
        ref={lanesScrollRef}
        onScroll={(event) => {
          if (hidden) return;
          savedLeft.current = event.currentTarget.scrollLeft;

          if (railScrollRef.current)
            railScrollRef.current.scrollLeft = event.currentTarget.scrollLeft;
        }}
        className="relative min-h-0 flex-1 snap-x snap-proximity overflow-x-auto overflow-y-hidden"
        data-work-lanes=""
      >
        <div
          {...composite}
          className={cn("grid h-full min-w-full", LANES_GUTTER_CLASS)}
          style={laneColumns(stages, hiddenStages !== null, false)}
        >
          {rendered.map((view) => (
            // INVARIANT: the wrapper is the query container, so the lane's own margin never changes the width its slips measure.
            <div
              key={view.scope}
              className={cn(
                "flex min-h-0 min-w-0 snap-start flex-col",
                WORK_LANE_CONTAINER_CLASS,
              )}
              data-work-lane-container=""
            >
              <section
                aria-label={stageLabel(view.lane.stage, windowDays)}
                aria-describedby={describedBy(view.lane)}
                data-work-lane={view.lane.stage}
                className={cn(
                  "mx-1 mb-2 flex min-h-0 min-w-0 flex-1 flex-col rounded-xl",
                  laneClass(view),
                )}
                {...laneDrop(view)}
              >
                <div
                  ref={scroller(view.scope)}
                  onScroll={saveTop(view.scope)}
                  className="relative min-h-0 flex-1 overflow-y-auto rounded-xl"
                >
                  {laneBody(view, false)}
                </div>
                {footer(view)}
              </section>
            </div>
          ))}
          {hiddenStages ? (
            <div aria-hidden="true" className={TRAILING_CLASS} />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      onFocus={roving.onFocus}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", hidden && "hidden")}
      data-work-board=""
      data-work-grouped={grouped ? "" : undefined}
    >
      {narrow ? (
        <WorkStageTabs
          lanes={lanes}
          loading={countsUnknown}
          selected={narrowStage ?? lanes[0]?.stage ?? "in_progress"}
          onSelect={setNarrowChoice}
          idBase={idBase}
          windowDays={windowDays}
          hidden={hiddenStages}
          panelShown={!empty}
        />
      ) : (
        <WorkRail
          lanes={lanes}
          loading={countsUnknown}
          dragging={dragId !== null}
          idBase={idBase}
          live={live}
          windowDays={windowDays}
          hidden={hiddenStages}
          scrollRef={railScrollRef}
        />
      )}
      {notice}
      {loading ? (
        <span role="status" className="sr-only">
          {WORK_COPY.loadingWork}
        </span>
      ) : null}
      <span id={keysId} className="sr-only">
        {WORK_COPY.boardKeys}
      </span>
      {lanesArea}
    </div>
  );
}
