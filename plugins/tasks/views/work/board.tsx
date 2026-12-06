import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { experimental_matchesShortcutKey as matchesShortcutKey } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { DelayedLoading } from "@/components/ui/delayed-loading";
import { usePointerCoarse } from "@/components/ui/hooks/use-pointer-coarse";
import { cn } from "@/lib/utils";
import type { WorkItem, WorkStage } from "../../shared/work-contract";
import {
  WORK_COPY,
  WORK_EMPTY_LANE,
  WORK_STAGE_LABELS,
  noDeploySourceNote,
} from "./copy";
import { WORK_OUTLINE_SOLID_CLASS } from "./focus";
import { bareShortcutAllowed } from "./keys";
import { WorkMoveMenu, type WorkItemMenuActions } from "./menu";
import {
  acceptsDrop,
  initialNarrowStage,
  laneSummary,
  moveDecision,
  moveFocus,
  moveGridFocus,
  type FocusKey,
  type PaneMode,
  type WorkDensity,
  type WorkLane,
} from "./model";
import {
  GUTTER_CLASS,
  WorkRail,
  WorkStageTabs,
  laneColumns,
  stageDomIds,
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
import {
  WORK_DRAG_TYPE,
  WORK_LANE_CONTAINER_CLASS,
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

export interface BoardDeploy {
  /** Projects in scope without a deploy source, named in the Merged footer. */
  missingNames: readonly string[];
  /** The scoped project has no deploy source: the Live lane says so. */
  scopedWithoutSource: boolean;
  canConfigure: boolean;
  onConnect: () => void;
}

export interface RailToggle {
  earlier: boolean;
  onEarlierChange: (earlier: boolean) => void;
}

export interface WorkBoardProps {
  lanes: WorkLane[];
  loading: boolean;
  /** No ledger has arrived, so the rail hides counts and signals. */
  countsUnknown: boolean;
  mode: PaneMode;
  singleStage: boolean;
  density: WorkDensity;
  now: number;
  selectedKey: string | null;
  idBase: string;
  toggle: RailToggle | null;
  live: RailLiveControls;
  deploy: BoardDeploy;
  actions: WorkItemMenuActions;
  onActivate: (item: WorkItem, taskPage: boolean) => void;
  notice?: ReactNode;
  empty?: ReactNode;
  hidden?: boolean;
  focusRequest: FocusRequest | null;
}

const moreId = (stage: WorkStage) => `more:${stage}`;

const LIVE_CONNECT_ID = "connect:live";

const MERGED_CONNECT_ID = "connect:merged";

interface LaneView {
  lane: WorkLane;
  visible: WorkItem[];
  hasMore: boolean;
  ghost: boolean;
  footer: boolean;
  roving: RovingLane;
}

export function WorkBoard({
  lanes,
  loading,
  countsUnknown,
  mode,
  singleStage,
  density,
  now,
  selectedKey,
  idBase,
  toggle,
  live,
  deploy,
  actions,
  onActivate,
  notice,
  empty,
  hidden = false,
  focusRequest,
}: WorkBoardProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const railScrollRef = useRef<HTMLDivElement>(null);
  const lanesScrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const laneScrollers = useRef(new Map<WorkStage, HTMLDivElement>());
  const savedLeft = useRef(0);
  const savedTops = useRef(new Map<WorkStage, number>());
  const lastFocusedRef = useRef<string | null>(null);
  const coarse = usePointerCoarse();
  const [shown, setShown] = useState<Partial<Record<WorkStage, number>>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<WorkStage | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [narrowChoice, setNarrowChoice] = useState<WorkStage | null>(null);
  const narrow = mode === "narrow";

  const itemsById = useMemo(
    () =>
      new Map(
        lanes.flatMap((lane) => lane.items.map((item) => [item.id, item])),
      ),
    [lanes],
  );

  const views: LaneView[] = lanes.map((lane) => {
    const limit = shown[lane.stage] ?? LANE_PAGE_SIZE;
    const visible = loading ? [] : lane.items.slice(0, limit);
    const hasMore = !loading && lane.items.length > limit;

    const ghost =
      !loading && lane.stage === "live" && deploy.scopedWithoutSource;

    const footer =
      !loading && lane.stage === "merged" && deploy.missingNames.length > 0;

    return {
      lane,
      visible,
      hasMore,
      ghost,
      footer,
      roving: {
        stage: lane.stage,
        slipIds: visible.map((item) => item.id),
        controlIds: [
          ...(hasMore ? [moreId(lane.stage)] : []),
          ...(ghost && deploy.canConfigure ? [LIVE_CONNECT_ID] : []),
          ...(footer && deploy.canConfigure ? [MERGED_CONNECT_ID] : []),
        ],
      },
    };
  });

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

  const rendered = narrow
    ? views.filter((view) => view.lane.stage === narrowStage)
    : views;

  // INVARIANT: scroll positions are restored before the roving hook restores focus.
  useLayoutEffect(() => {
    if (hidden) return;
    const scroller = lanesScrollRef.current;

    if (scroller && scroller.scrollLeft !== savedLeft.current) {
      scroller.scrollLeft = savedLeft.current;

      if (railScrollRef.current)
        railScrollRef.current.scrollLeft = savedLeft.current;
    }

    for (const [stage, element] of laneScrollers.current) {
      const top = savedTops.current.get(stage) ?? 0;

      if (element.scrollTop !== top) element.scrollTop = top;
    }
  }, [hidden]);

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
      setOverStage(null);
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

  const laneDrop = (stage: WorkStage) => ({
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

      if (overStage !== stage) setOverStage(stage);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      )
        return;
      setOverStage((current) => (current === stage ? null : current));
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      setOverStage(null);
      setDragId(null);

      if (!acceptsDrop(stage)) return;
      const item = itemsById.get(event.dataTransfer.getData(WORK_DRAG_TYPE));

      if (item) actions.onMove(item, stage);
    },
  });

  const focusKeyMove = (id: string, key: FocusKey) => {
    if (singleStage) {
      const view = rendered[0];

      if (!view) return;
      const ids = laneIds(view.roving);
      const index = ids.indexOf(id);
      const grid = gridRef.current;

      const columns = grid
        ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean)
            .length || 1
        : 1;

      const target =
        ids[
          moveGridFocus(
            {
              slips: view.roving.slipIds.length,
              trailing: view.roving.controlIds.length,
            },
            index,
            key,
            columns,
          )
        ];

      if (target !== undefined) roving.focusEntry(target);

      return;
    }

    const source = narrow ? views : rendered;

    const laneIndex = source.findIndex((view) =>
      laneIds(view.roving).includes(id),
    );

    const view = source[laneIndex];

    if (!view) return;

    const next = moveFocus(
      source.map((entry) => ({
        slips: entry.roving.slipIds.length,
        trailing: entry.roving.controlIds.length,
      })),
      { lane: laneIndex, index: laneIds(view.roving).indexOf(id) },
      key,
    );

    const targetView = source[next.lane];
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

  const gap = density === "compact" ? "gap-1" : "gap-1.5";

  const control = (id: string) => ({
    ref: roving.register(id),
    tabIndex: roving.tabbableId === id ? 0 : -1,
    [ENTRY_ATTRIBUTE]: id,
  });

  const laneBody = (view: LaneView, grid: boolean) => {
    const { lane } = view;

    if (loading)
      return (
        <DelayedLoading>
          <div className={cn("flex flex-col", gap)}>
            {[0, 1, 2].map((index) => (
              <WorkSlipSkeleton key={index} density={density} />
            ))}
          </div>
        </DelayedLoading>
      );

    return (
      <>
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
                  setOverStage(null);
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
          <p className="px-1 pt-1 text-xs text-subtle-foreground">
            {WORK_EMPTY_LANE[lane.stage]}
          </p>
        )}
        {view.ghost ? (
          <div className="px-1 pt-1 text-xs text-muted-foreground">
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
                [lane.stage]:
                  (current[lane.stage] ?? LANE_PAGE_SIZE) + LANE_PAGE_SIZE,
              }));

              if (revealed) roving.queueFocus(revealed.id);
            }}
            {...control(moreId(lane.stage))}
          >
            {WORK_COPY.showMore}
          </Button>
        ) : null}
      </>
    );
  };

  const footer = (view: LaneView) =>
    view.footer ? (
      <footer className="shrink-0 border-t border-border-hairline px-3 py-2 text-xs text-muted-foreground">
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

  const laneClass = (stage: WorkStage) =>
    cn(
      overStage === stage && "bg-state-hover ring-1 ring-inset ring-ring",
      stage === "live" && dragId !== null && "opacity-60",
    );

  const describedBy = (lane: WorkLane) =>
    laneSummary(lane.items).signals.length > 0 && !loading
      ? stageDomIds(idBase, lane.stage).description
      : undefined;

  const keysId = `${idBase}-keys`;

  const composite = {
    role: "group" as const,
    "aria-label": WORK_COPY.boardLabel,
    "aria-describedby": keysId,
    "aria-busy": loading || undefined,
    onKeyDown,
  };

  let lanesArea: ReactNode;

  if (empty) {
    lanesArea = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto">
        {empty}
      </div>
    );
  } else if (narrow || singleStage) {
    const view = rendered[0];
    const ids = view ? stageDomIds(idBase, view.lane.stage) : null;

    lanesArea = view ? (
      <div {...composite} className="flex min-h-0 flex-1 flex-col">
        <section
          {...(narrow
            ? {
                role: "tabpanel",
                id: ids?.panel,
                "aria-labelledby": ids?.tab,
              }
            : { "aria-label": WORK_STAGE_LABELS[view.lane.stage] })}
          aria-describedby={describedBy(view.lane)}
          data-work-lane={view.lane.stage}
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            !singleStage && WORK_LANE_CONTAINER_CLASS,
            laneClass(view.lane.stage),
          )}
          {...(narrow ? {} : laneDrop(view.lane.stage))}
        >
          <div
            ref={(element) => {
              if (element) laneScrollers.current.set(view.lane.stage, element);
              else laneScrollers.current.delete(view.lane.stage);
            }}
            onScroll={(event) =>
              savedTops.current.set(
                view.lane.stage,
                event.currentTarget.scrollTop,
              )
            }
            className="relative min-h-0 flex-1 overflow-y-auto p-2"
          >
            {laneBody(view, singleStage)}
          </div>
          {footer(view)}
        </section>
      </div>
    ) : null;
  } else {
    lanesArea = (
      <div
        ref={lanesScrollRef}
        onScroll={(event) => {
          savedLeft.current = event.currentTarget.scrollLeft;

          if (railScrollRef.current)
            railScrollRef.current.scrollLeft = event.currentTarget.scrollLeft;
        }}
        className={cn(
          "relative min-h-0 flex-1 snap-x snap-proximity overflow-x-auto overflow-y-hidden",
          toggle && "scroll-pl-7 pointer-coarse:scroll-pl-10",
        )}
        data-work-lanes=""
      >
        <div
          {...composite}
          className="grid h-full min-w-full"
          style={laneColumns(rendered.length, toggle !== null, false)}
        >
          {toggle ? (
            <div
              aria-hidden="true"
              className={cn("sticky left-0 z-10 bg-background", GUTTER_CLASS)}
            />
          ) : null}
          {rendered.map((view, index) => (
            // INVARIANT: the unbordered wrapper is the query container, so a lane with a seam switches at the same width as one without.
            <div
              key={view.lane.stage}
              className={cn(
                "flex min-h-0 min-w-0 snap-start flex-col",
                WORK_LANE_CONTAINER_CLASS,
              )}
              data-work-lane-container=""
            >
              <section
                aria-label={WORK_STAGE_LABELS[view.lane.stage]}
                aria-describedby={describedBy(view.lane)}
                data-work-lane={view.lane.stage}
                className={cn(
                  "flex min-h-0 min-w-0 flex-1 flex-col",
                  (index > 0 || toggle) &&
                    "border-l border-border-seam-vertical",
                  laneClass(view.lane.stage),
                )}
                {...laneDrop(view.lane.stage)}
              >
                <div
                  ref={(element) => {
                    if (element)
                      laneScrollers.current.set(view.lane.stage, element);
                    else laneScrollers.current.delete(view.lane.stage);
                  }}
                  onScroll={(event) =>
                    savedTops.current.set(
                      view.lane.stage,
                      event.currentTarget.scrollTop,
                    )
                  }
                  className="relative min-h-0 flex-1 overflow-y-auto p-2"
                >
                  {laneBody(view, false)}
                </div>
                {footer(view)}
              </section>
            </div>
          ))}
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
    >
      {narrow ? (
        <WorkStageTabs
          lanes={lanes}
          loading={countsUnknown}
          selected={narrowStage ?? lanes[0]?.stage ?? "in_progress"}
          onSelect={setNarrowChoice}
          idBase={idBase}
          toggle={toggle}
          panelShown={!empty}
        />
      ) : (
        <WorkRail
          lanes={lanes}
          loading={countsUnknown}
          dragging={dragId !== null}
          idBase={idBase}
          live={live}
          toggle={toggle}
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
