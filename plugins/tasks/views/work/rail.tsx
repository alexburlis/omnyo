import {
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from "react";
import { Button } from "@/components/ui/button";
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
import type { WorkStage } from "../../shared/work-contract";
import {
  WORK_COPY,
  WORK_STAGE_LABELS,
  WORK_STAGE_NAMES,
  WORK_STAGE_WINDOWED,
  deploySourcesLabel,
  railCellLabel,
} from "./copy";
import { WORK_INSET_FOCUS_RING_CLASS, WORK_OUTLINE_SOLID_CLASS } from "./focus";
import {
  URGENT_LANE_SIGNALS,
  laneSummary,
  type LaneSignalKind,
  type WorkLane,
} from "./model";

const SIGNAL_TEXT_CLASS: Record<LaneSignalKind, string> = {
  needs_you: "text-attention-text",
  failing: "text-destructive-text",
  unreadable: "text-attention-text",
  running: "text-success-foreground",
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

export const GUTTER_CLASS = "w-7 pointer-coarse:w-10";

/** Board and rail share one column template so every cell is its lane's width. */
export function laneColumns(
  count: number,
  gutter: boolean,
  equal: boolean,
): CSSProperties {
  const lane = equal ? "minmax(0, 1fr)" : "minmax(208px, 1fr)";

  return {
    gridTemplateColumns: `${gutter ? "auto " : ""}repeat(${count}, ${lane})`,
  };
}

export function EarlierToggle({
  earlier,
  onEarlierChange,
}: {
  earlier: boolean;
  onEarlierChange: (earlier: boolean) => void;
}) {
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      aria-label={WORK_COPY.earlierStages}
      aria-pressed={earlier}
      data-work-earlier-toggle=""
      onClick={() => onEarlierChange(!earlier)}
      className={cn("text-muted-foreground", WORK_OUTLINE_SOLID_CLASS)}
    >
      <Icon
        name={earlier ? "ChevronRight" : "ChevronLeft"}
        aria-hidden="true"
      />
    </Button>
  );
}

export interface RailLiveControls {
  deploySourceCount: number;
  onDeploySource: (() => void) | null;
}

interface RailCellProps {
  lane: WorkLane;
  loading: boolean;
  dragging: boolean;
  ids: ReturnType<typeof stageDomIds>;
  live: RailLiveControls;
  first: boolean;
}

function RailCell({
  lane,
  loading,
  dragging,
  ids,
  live,
  first,
}: RailCellProps) {
  const summary = laneSummary(lane.items);
  const isLive = lane.stage === "live";
  const setByDeploys = isLive && dragging;

  const tooltipLines = [
    ...summary.signals.map((signal) => signal.label),
    ...(isLive ? [deploySourcesLabel(live.deploySourceCount)] : []),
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
            ? WORK_STAGE_LABELS[lane.stage]
            : railCellLabel(lane.stage, summary.count)
        }
        aria-describedby={descriptionText ? ids.description : undefined}
        className={cn(
          "flex h-9 min-w-0 items-center gap-1.5 border-b border-border-hairline px-3",
          !first && "border-l border-l-border-seam-vertical",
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
              {loading ? null : (
                <span className={SECTION_COUNT_CLASS} aria-hidden="true">
                  {summary.count}
                </span>
              )}
              {WORK_STAGE_WINDOWED.has(lane.stage) ? (
                <span
                  className="shrink-0 text-xs text-subtle-foreground @max-[240px]/work-rail-cell:hidden"
                  aria-hidden="true"
                  data-work-window-note=""
                >
                  {WORK_COPY.windowNote}
                </span>
              ) : null}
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
  toggle: { earlier: boolean; onEarlierChange: (on: boolean) => void } | null;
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
  toggle,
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
        className="grid min-w-full"
        style={laneColumns(lanes.length, toggle !== null, equal)}
      >
        {toggle ? (
          <div
            className={cn(
              "sticky left-0 z-10 flex h-9 items-center justify-center border-b border-border-hairline bg-background",
              GUTTER_CLASS,
            )}
          >
            <EarlierToggle
              earlier={toggle.earlier}
              onEarlierChange={toggle.onEarlierChange}
            />
          </div>
        ) : null}
        {lanes.map((lane, index) => (
          <RailCell
            key={lane.stage}
            lane={lane}
            loading={loading}
            dragging={dragging}
            ids={stageDomIds(idBase, lane.stage)}
            live={live}
            first={index === 0 && toggle === null}
          />
        ))}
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
  toggle: { earlier: boolean; onEarlierChange: (on: boolean) => void } | null;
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
  toggle,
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
      {toggle ? (
        <div
          className={cn(
            "flex shrink-0 items-center justify-center",
            GUTTER_CLASS,
          )}
        >
          <EarlierToggle
            earlier={toggle.earlier}
            onEarlierChange={toggle.onEarlierChange}
          />
        </div>
      ) : null}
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
                  ? WORK_STAGE_LABELS[lane.stage]
                  : railCellLabel(lane.stage, summary.count)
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
              {loading ? null : (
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
    </div>
  );
}
