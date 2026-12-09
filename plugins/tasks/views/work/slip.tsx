import type { MouseEvent, ReactNode } from "react";
import { experimental_ProviderIcon as ProviderIcon } from "@omnyo/plugin-sdk/app";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { ResponsiveContextMenu } from "@/components/ui/responsive-context-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusDot } from "@/components/ui/status-row";
import { cn } from "@/lib/utils";
import { PriorityIcon } from "../../shared/icons";
import type { WorkItem } from "../../shared/work-contract";
import { WORK_COPY } from "./copy";
import { WORK_FOCUS_RING_CLASS } from "./focus";
import { WorkGlyph } from "./icons";
import { WorkItemMenuItems, type WorkItemMenuActions } from "./menu";
import {
  slipAccessibleName,
  slipAttention,
  slipEvidence,
  slipTone,
  type SlipAttention,
  type WorkDensity,
} from "./model";
import { personInitials, useProviderName } from "./people";

export const WORK_DRAG_TYPE = "application/x-omnyo-work-item";

/** Marks the unbordered wrapper around a board lane, which its slips measure to drop the key below 240 px. */
export const WORK_LANE_CONTAINER_CLASS = "@container/work-lane";

const ATTENTION_CLASS: Record<SlipAttention["kind"], string> = {
  review: "text-attention-text",
  failing: "text-destructive-text",
  repository: "text-attention-text",
};

/** The owner's 16 px avatar, led by the delegate's provider mark as its own 12 px glyph. */
export function WorkOwnerMark({ item }: { item: WorkItem }) {
  const name = item.owner?.displayName ?? WORK_COPY.noOwner;
  const delegateName = useProviderName(item.delegate?.providerId ?? null);

  return (
    <span className="inline-flex shrink-0 items-center gap-1" title={name}>
      {item.delegate?.providerId ? (
        <ProviderIcon
          providerKind="agent"
          provider={{ id: item.delegate.providerId }}
          fallback="Bot"
          className="size-3 shrink-0 text-muted-foreground"
          aria-label={delegateName ?? item.delegate.providerId}
        />
      ) : null}
      <Avatar className="size-4">
        {item.owner?.avatarUrl ? (
          <AvatarImage src={item.owner.avatarUrl} alt="" />
        ) : null}
        <AvatarFallback className="text-2xs font-medium">
          {item.owner ? personInitials(name) : "–"}
        </AvatarFallback>
      </Avatar>
      <span className="sr-only">{name}</span>
    </span>
  );
}

/** The item's milestone as a diamond and a truncated name; it gives way to the evidence before it. */
export function MilestoneMark({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-[40%] shrink items-center gap-1 text-xs text-muted-foreground",
        className,
      )}
      title={name}
      data-work-milestone=""
    >
      <WorkGlyph name="milestone" className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

export function ProjectMark({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-1.5 shrink-0 rounded-[1px]"
      style={{ backgroundColor: color }}
    />
  );
}

/** The 8 px state dot, centred on the first line of `text-sm` copy. */
export function SlipDot({ item }: { item: WorkItem }) {
  const tone = slipTone(item);

  return (
    <span className="flex h-[1.375em] shrink-0 items-center text-sm">
      <StatusDot tone={tone.tone} label={tone.label} />
    </span>
  );
}

export interface WorkSlipProps {
  item: WorkItem;
  now: number;
  density: WorkDensity;
  /** Comfortable slips name the milestone unless the view already groups or scopes by it. */
  showMilestone: boolean;
  selected: boolean;
  tabbable: boolean;
  draggable: boolean;
  dragging: boolean;
  anyDragging: boolean;
  entryRef: (element: HTMLDivElement | null) => void;
  actions: WorkItemMenuActions;
  onActivate: (item: WorkItem, taskPage: boolean) => void;
  onDragStart: (item: WorkItem) => void;
  onDragEnd: () => void;
  onMenuClosed: (item: WorkItem) => void;
  children?: ReactNode;
}

export function WorkSlip({
  item,
  now,
  density,
  showMilestone,
  selected,
  tabbable,
  draggable,
  dragging,
  anyDragging,
  entryRef,
  actions,
  onActivate,
  onDragStart,
  onDragEnd,
  onMenuClosed,
  children,
}: WorkSlipProps) {
  const attention = slipAttention(item, now);
  const evidence = slipEvidence(item, now, attention).join(" · ");
  const compact = density === "compact";
  const hasTail = (compact && attention !== null) || evidence !== "";
  const showPriority = item.priority === "urgent" || item.priority === "high";
  const milestone = showMilestone && !compact ? item.milestone : null;

  return (
    <ResponsiveContextMenu
      label={item.key}
      dragging={anyDragging}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onMenuClosed(item);
      }}
      renderItems={({ surface }) => (
        <WorkItemMenuItems
          item={item}
          surface={surface}
          withOpen
          actions={actions}
        />
      )}
    >
      <div
        ref={entryRef}
        role="button"
        tabIndex={tabbable ? 0 : -1}
        aria-label={slipAccessibleName(item, now)}
        aria-current={selected ? "true" : undefined}
        data-work-entry={item.id}
        data-work-item-id={item.id}
        data-work-item-key={item.key}
        data-work-slip=""
        draggable={draggable}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(WORK_DRAG_TYPE, item.id);
          // INVARIANT: a refresh can remount the slip mid-drag; dragend still fires on the detached node, but React no longer sees it.
          event.currentTarget.addEventListener("dragend", onDragEnd, {
            once: true,
          });
          onDragStart(item);
        }}
        onClick={(event: MouseEvent<HTMLDivElement>) => {
          // INVARIANT: clicks inside a portalled menu bubble here through React; only the slip's own clicks activate it.
          if (!event.currentTarget.contains(event.target as Node)) return;
          onActivate(item, event.metaKey || event.ctrlKey);
        }}
        className={cn(
          "relative block w-full min-w-0 cursor-default select-none rounded-[10px] border text-left pointer-coarse:min-h-11",
          compact ? "px-2.5 py-1.5" : "px-3 py-2.5",
          selected
            ? "border-surface-selected-border bg-surface-selected"
            : "border-border bg-card hover:bg-state-hover",
          dragging && "opacity-50",
          WORK_FOCUS_RING_CLASS,
        )}
      >
        <div className="flex min-w-0 items-start gap-2">
          <SlipDot item={item} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-start gap-1.5">
              <p
                className={cn(
                  "min-w-0 flex-1 text-sm font-medium leading-snug text-foreground",
                  compact ? "truncate" : "line-clamp-2",
                )}
              >
                {item.title}
              </p>
              {showPriority ? (
                <span className="flex h-[1.375em] shrink-0 items-center text-sm">
                  <PriorityIcon
                    priority={item.priority}
                    className="text-muted-foreground"
                  />
                </span>
              ) : null}
            </div>
            <div className="mt-1 flex h-4 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <ProjectMark color={item.projectColor} />
              {/* INVARIANT: key and evidence share one text run, so the separator after the key spaces like the ones inside the evidence. */}
              <span className="min-w-0 flex-1 truncate" data-work-slip-meta="">
                {/* INVARIANT: the key leaves with its own separator, and the accessible name still carries it. */}
                <span
                  className="@max-[240px]/work-lane:hidden"
                  data-work-slip-key=""
                >
                  <span className="tabular-nums">{item.key}</span>
                  {hasTail ? " · " : null}
                </span>
                {compact && attention ? (
                  <span className={ATTENTION_CLASS[attention.kind]}>
                    {attention.text}
                  </span>
                ) : (
                  evidence
                )}
              </span>
              {milestone ? (
                <MilestoneMark
                  name={milestone.name}
                  className="@max-[240px]/work-lane:hidden"
                />
              ) : null}
              <WorkOwnerMark item={item} />
            </div>
            {!compact && attention ? (
              <p
                className={cn(
                  "mt-0.5 truncate text-xs",
                  ATTENTION_CLASS[attention.kind],
                )}
              >
                {attention.text}
              </p>
            ) : null}
          </div>
        </div>
        {children}
      </div>
    </ResponsiveContextMenu>
  );
}

export function WorkSlipSkeleton({ density }: { density: WorkDensity }) {
  const compact = density === "compact";

  return (
    <div
      aria-hidden="true"
      className={cn(
        "rounded-[10px] border border-border bg-card",
        compact ? "px-2.5 py-1.5" : "px-3 py-2.5",
      )}
    >
      <div className="flex items-start gap-2">
        <span className="flex h-[1.375em] items-center text-sm">
          <Skeleton className="size-2 rounded-full" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex h-[1.375em] items-center text-sm">
            <Skeleton className="h-3 w-3/4" />
          </div>
          <div className="mt-1 flex h-4 items-center">
            <Skeleton className="h-2.5 w-14" />
            <Skeleton className="ml-2 h-2.5 w-16" />
            <span className="flex-1" />
            <Skeleton className="size-4 rounded-full" />
          </div>
        </div>
      </div>
      {!compact ? (
        <div className="mt-2 flex items-center gap-2">
          <Skeleton className="h-2.5 w-3/5" />
          <span className="flex-1" />
          <Skeleton className="h-2.5 w-8" />
        </div>
      ) : null}
    </div>
  );
}
