import {
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import {
  SECTION_COUNT_CLASS,
  SECTION_TITLE_CLASS,
} from "@/components/ui/section-header";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { WorkStage, WorkWindowDays } from "../../shared/work-contract";
import {
  WORK_COPY,
  WORK_STAGE_NAMES,
  WORK_STAGE_WINDOWED,
  deploySourcesLabel,
  hiddenStagesLabel,
  railCellLabel,
  showStageLabel,
  stageLabel,
  windowNote,
} from "./copy";
import { WorkGlyph } from "./icons";
import { WORK_INSET_FOCUS_RING_CLASS, WORK_OUTLINE_SOLID_CLASS } from "./focus";
import {
  URGENT_LANE_SIGNALS,
  laneSummary,
  settledStage,
  type LaneSignalKind,
  type WorkLane,
} from "./model";

const SIGNAL_TEXT_CLASS: Record<LaneSignalKind, string> = {
  needs_you: "text-status-needs-you-text",
  failing: "text-destructive-text",
  unreadable: "text-status-needs-you-text",
  running: "text-status-running-text",
  not_released: "text-muted-foreground",
};

const SIGNAL_DOT_CLASS: Partial<Record<LaneSignalKind, string>> = {
  needs_you: "bg-attention",
  failing: "bg-destructive",
  unreadable: "bg-attention",
};

/** Ids shared by a rail cell or tab and its lane, so both name the same stage. */
export function stageDomIds(base: string, stage: WorkStage) {
  return {
    cell: `${base}-cell-${stage}`,
    description: `${base}-signals-${stage}`,
    tab: `${base}-tab-${stage}`,
    panel: `${base}-panel-${stage}`,
  };
}

/** The trailing column that holds the hidden-stages control in the rail and stays empty under it on the board. */
export const TRAILING_CLASS = "w-12";

/** TRAILING_CLASS in pixels, for the grouped board's minimum width. */
export const TRAILING_WIDTH = 48;

/** The narrowest a board lane gets before the lanes scroll sideways. */
export const LANE_MIN_WIDTH = 208;

/** The gutter at both ends of the board's columns and their headings. */
export const LANES_GUTTER_CLASS = "px-1";

/** LANES_GUTTER_CLASS on both sides in pixels, for the grouped board's minimum width. */
export const LANES_GUTTER_WIDTH = 8;

/**
 * Board and rail share one column template so every cell is its lane's width.
 * Lanes holding cards take a little more room than those holding finished work.
 */
export function laneColumns(
  stages: readonly WorkStage[],
  trailing: boolean,
  equal: boolean,
): CSSProperties {
  const columns = stages.map((stage) =>
    equal
      ? "minmax(0, 1fr)"
      : `minmax(${LANE_MIN_WIDTH}px, ${settledStage(stage) ? "1fr" : "1.17fr"})`,
  );

  return {
    gridTemplateColumns: [...columns, ...(trailing ? ["auto"] : [])].join(" "),
  };
}

export interface HiddenStagesControl {
  stages: readonly WorkStage[];
  onShow: (stage: WorkStage) => void;
}

/** One quiet control naming how many stages Display hides; choosing one switches it back on. */
export function HiddenStagesMenu({ hidden }: { hidden: HiddenStagesControl }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={hiddenStagesLabel(hidden.stages.length)}
          data-work-hidden-stages=""
          className={cn(
            "gap-1 px-1.5 text-muted-foreground tabular-nums",
            WORK_OUTLINE_SOLID_CLASS,
          )}
        >
          <WorkGlyph name="hidden" className="size-3.5" />
          {hidden.stages.length}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={hiddenStagesLabel(hidden.stages.length)}
      >
        <DropdownMenuLabel>
          {hiddenStagesLabel(hidden.stages.length)}
        </DropdownMenuLabel>
        {hidden.stages.map((stage) => (
          <DropdownMenuItem
            key={stage}
            aria-label={showStageLabel(stage)}
            onSelect={() => hidden.onShow(stage)}
          >
            {WORK_STAGE_NAMES[stage]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface RailLiveControls {
  deploySourceCount: number;
  onDeploySource: (() => void) | null;
}

/** Above a list no lane shows where a cell ends, so its cells keep their lines; a board's lanes do that themselves. */
type RailSeam = "none" | "first" | "between";

interface RailCellProps {
  lane: WorkLane;
  loading: boolean;
  dragging: boolean;
  ids: ReturnType<typeof stageDomIds>;
  live: RailLiveControls;
  seam: RailSeam;
  windowDays: WorkWindowDays;
}

function RailCell({
  lane,
  loading,
  dragging,
  ids,
  live,
  seam,
  windowDays,
}: RailCellProps) {
  const note = WORK_STAGE_WINDOWED.has(lane.stage)
    ? windowNote(windowDays)
    : null;

  const summary = laneSummary(lane.items);
  const isLive = lane.stage === "live";
  const setByDeploys = isLive && dragging;

  const tooltipLines = [
    ...summary.signals.map((signal) => signal.label),
    ...(isLive && !loading ? [deploySourcesLabel(live.deploySourceCount)] : []),
  ];

  const descriptionText = tooltipLines.join(", ");

  // INVARIANT: the unpadded wrapper is the query container, so the 240 px test reads the cell's full width.
  return (
    <div className="@container/work-rail-cell min-w-0">
      <div
        id={ids.cell}
        role="group"
        tabIndex={-1}
        data-work-rail-cell={lane.stage}
        aria-label={
          loading
            ? stageLabel(lane.stage, windowDays)
            : railCellLabel(lane.stage, summary.count, windowDays)
        }
        aria-describedby={descriptionText ? ids.description : undefined}
        className={cn(
          "flex h-9 min-w-0 items-center gap-1.5",
          seam === "none"
            ? "pl-5 pr-3"
            : "border-b border-border-hairline px-3",
          seam === "between" && "border-l border-l-border-seam-vertical",
          WORK_INSET_FOCUS_RING_CLASS,
        )}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span
                className={cn(SECTION_TITLE_CLASS, "shrink-0")}
                aria-hidden="true"
              >
                {WORK_STAGE_NAMES[lane.stage]}
              </span>
              {loading ? (
                <Skeleton aria-hidden="true" className="h-3 w-5" />
              ) : (
                <span className={SECTION_COUNT_CLASS} aria-hidden="true">
                  {summary.count}
                </span>
              )}
              {note === null ? null : (
                <span
                  className="shrink-0 text-xs text-subtle-foreground @max-[240px]/work-rail-cell:hidden"
                  aria-hidden="true"
                  data-work-window-note=""
                >
                  {note}
                </span>
              )}
              <span className="min-w-0 flex-1" />
              {setByDeploys ? (
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {WORK_COPY.setByDeploys}
                </span>
              ) : summary.top && !loading ? (
                <span
                  className={cn(
                    "min-w-0 truncate text-xs",
                    SIGNAL_TEXT_CLASS[summary.top.kind],
                  )}
                  aria-hidden="true"
                >
                  {summary.top.label}
                </span>
              ) : null}
            </span>
          </TooltipTrigger>
          {tooltipLines.length > 0 && !loading ? (
            <TooltipContent side="bottom" align="start">
              {tooltipLines.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </TooltipContent>
          ) : null}
        </Tooltip>
        {descriptionText ? (
          <span id={ids.description} className="sr-only">
            {descriptionText}
          </span>
        ) : null}
        {isLive && live.onDeploySource ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={WORK_COPY.deploySource}
            onClick={live.onDeploySource}
            className={cn(
              "-mr-1 text-muted-foreground",
              WORK_OUTLINE_SOLID_CLASS,
            )}
          >
            <Icon name="Settings" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface WorkRailProps {
  lanes: WorkLane[];
  loading: boolean;
  dragging: boolean;
  idBase: string;
  live: RailLiveControls;
  windowDays: WorkWindowDays;
  hidden: HiddenStagesControl | null;
  equal?: boolean;
  scrollRef?: Ref<HTMLDivElement>;
}

/** The 36 px stage rail for panes 640 px and wider. */
export function WorkRail({
  lanes,
  loading,
  dragging,
  idBase,
  live,
  windowDays,
  hidden,
  equal = false,
  scrollRef,
}: WorkRailProps) {
  return (
    <div
      ref={scrollRef}
      className="relative shrink-0 overflow-hidden"
      data-work-rail=""
    >
      <div
        className={cn("grid min-w-full", !equal && LANES_GUTTER_CLASS)}
        style={laneColumns(
          lanes.map((lane) => lane.stage),
          hidden !== null,
          equal,
        )}
      >
        {lanes.map((lane, index) => (
          <RailCell
            key={lane.stage}
            lane={lane}
            loading={loading}
            dragging={dragging}
            ids={stageDomIds(idBase, lane.stage)}
            live={live}
            seam={!equal ? "none" : index === 0 ? "first" : "between"}
            windowDays={windowDays}
          />
        ))}
        {hidden ? (
          <div
            className={cn(
              "sticky right-0 z-10 flex h-9 items-center justify-center bg-background",
              equal &&
                "border-b border-l border-border-hairline border-l-border-seam-vertical",
              TRAILING_CLASS,
            )}
          >
            <HiddenStagesMenu hidden={hidden} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface WorkStageTabsProps {
  lanes: WorkLane[];
  loading: boolean;
  selected: WorkStage;
  onSelect: (stage: WorkStage) => void;
  idBase: string;
  windowDays: WorkWindowDays;
  hidden: HiddenStagesControl | null;
  /** False while an empty or error state replaces the lane panel. */
  panelShown: boolean;
}

/** Below 640 px the rail becomes a tablist; one lane shows at a time. */
export function WorkStageTabs({
  lanes,
  loading,
  selected,
  onSelect,
  idBase,
  windowDays,
  hidden,
  panelShown,
}: WorkStageTabsProps) {
  const tabRefs = useRef(new Map<WorkStage, HTMLButtonElement>());

  const select = (index: number) => {
    const lane = lanes[(index + lanes.length) % lanes.length];

    if (!lane) return;
    onSelect(lane.stage);
    tabRefs.current.get(lane.stage)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = lanes.findIndex((lane) => lane.stage === selected);

    if (event.key === "ArrowRight") select(index + 1);
    else if (event.key === "ArrowLeft") select(index - 1);
    else if (event.key === "Home") select(0);
    else if (event.key === "End") select(lanes.length - 1);
    else return;
    event.preventDefault();
  };

  return (
    <div className="flex min-h-9 shrink-0 items-stretch border-b border-border-hairline">
      <div
        role="tablist"
        aria-label={WORK_COPY.stages}
        className="flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto px-1"
      >
        {lanes.map((lane) => {
          const summary = laneSummary(lane.items);
          const ids = stageDomIds(idBase, lane.stage);
          const active = lane.stage === selected;
          const top = summary.top;

          const dot =
            top && URGENT_LANE_SIGNALS.includes(top.kind)
              ? SIGNAL_DOT_CLASS[top.kind]
              : undefined;

          const descriptionText = summary.signals
            .map((signal) => signal.label)
            .join(", ");

          return (
            <button
              key={lane.stage}
              ref={(element) => {
                if (element) tabRefs.current.set(lane.stage, element);
                else tabRefs.current.delete(lane.stage);
              }}
              type="button"
              role="tab"
              id={ids.tab}
              aria-selected={active}
              aria-controls={active && panelShown ? ids.panel : undefined}
              aria-label={
                loading
                  ? stageLabel(lane.stage, windowDays)
                  : railCellLabel(lane.stage, summary.count, windowDays)
              }
              aria-describedby={descriptionText ? ids.description : undefined}
              tabIndex={active ? 0 : -1}
              data-work-rail-cell={lane.stage}
              onClick={() => onSelect(lane.stage)}
              onKeyDown={onKeyDown}
              className={cn(
                "relative flex shrink-0 items-center gap-1.5 rounded-md px-2 text-xs pointer-coarse:min-h-9",
                active
                  ? "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground"
                  : "text-muted-foreground hover:bg-state-hover",
                WORK_INSET_FOCUS_RING_CLASS,
              )}
            >
              <span className="font-semibold">
                {WORK_STAGE_NAMES[lane.stage]}
              </span>
              {loading ? (
                <Skeleton aria-hidden="true" className="h-3 w-5" />
              ) : (
                <span className={SECTION_COUNT_CLASS}>{summary.count}</span>
              )}
              {dot && !loading ? (
                <span
                  aria-hidden="true"
                  className={cn("size-1.5 rounded-full", dot)}
                />
              ) : null}
              {descriptionText ? (
                <span id={ids.description} className="sr-only">
                  {descriptionText}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {hidden ? (
        <div className="flex shrink-0 items-center px-1">
          <HiddenStagesMenu hidden={hidden} />
        </div>
      ) : null}
    </div>
  );
}
