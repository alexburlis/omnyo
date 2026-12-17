import type { MouseEvent, ReactNode } from "react";
import { experimental_ProviderIcon as ProviderIcon } from "@omnyo/plugin-sdk/app";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Icon } from "@/components/ui/icon";
import { ResponsiveContextMenu } from "@/components/ui/responsive-context-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusDot, type StatusTone } from "@/components/ui/status-row";
import { cn } from "@/lib/utils";
import { PriorityIcon } from "../../shared/icons";
import type { WorkItem, WorkStage } from "../../shared/work-contract";
import type { WorkAttentionKind } from "../../shared/work-order";
import { WORK_COPY } from "./copy";
import { WORK_FOCUS_RING_CLASS } from "./focus";
import { WorkGlyph } from "./icons";
import { WorkItemMenuItems, type WorkItemMenuActions } from "./menu";
import {
  settledStage,
  shortAge,
  slipAccessibleName,
  slipFact,
  slipTone,
  type SlipFact,
  type WorkDensity,
} from "./model";
import { personInitials, useProviderName } from "./people";

export const WORK_DRAG_TYPE = "application/x-omnyo-work-item";

/** Marks the unbordered wrapper around a board lane, which its slips measure to shorten themselves in a narrow one. */
export const WORK_LANE_CONTAINER_CLASS = "@container/work-lane";

/** The ground cards stand on; an empty lane keeps one row of it. */
export const WORK_LANE_WELL_CLASS =
  "min-h-[50px] rounded-xl bg-[color-mix(in_oklab,var(--ink)_4.5%,transparent)] p-1.5";

/** Text that asks for a person, on a slip or a list row; dark enough to read on its own tint. */
export const WORK_ATTENTION_CLASS: Record<WorkAttentionKind, string> = {
  review: "text-status-needs-you-text",
  failing:
    "text-[color-mix(in_oklab,var(--destructive-text)_80%,var(--foreground))]",
  repository: "text-status-needs-you-text",
};

/** A card that asks for a person carries its tone; no other slip is tinted. */
const CARD_TINT_CLASS: Record<WorkAttentionKind, string> = {
  review:
    "bg-[color-mix(in_oklab,var(--attention)_18%,var(--surface-elevated))]",
  failing:
    "bg-[color-mix(in_oklab,var(--destructive)_11%,var(--surface-elevated))]",
  repository:
    "bg-[color-mix(in_oklab,var(--attention)_18%,var(--surface-elevated))]",
};

const SELECTED_CARD_CLASS =
  "bg-[color-mix(in_oklab,var(--primary)_12%,var(--surface-elevated))]";

/** Shown on hover and keyboard focus, and always on touch, which has neither. */
const PEEK_CLASS =
  "hidden shrink-0 items-center gap-2 whitespace-nowrap text-xs leading-snug text-muted-foreground group-hover/slip:flex group-focus-visible/slip:flex pointer-coarse:flex";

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

/** The state mark, centred on the first line of `text-sm` copy. */
export function SlipDot({ item }: { item: WorkItem }) {
  const tone = slipTone(item);

  return (
    <span className="flex h-[1.375em] shrink-0 items-center text-sm">
      <StatusDot tone={tone.tone} label={tone.label} />
    </span>
  );
}

function SlipFactLine({
  fact,
  selected,
}: {
  fact: SlipFact;
  selected: boolean;
}) {
  const plain = selected ? "text-foreground" : "text-muted-foreground";

  return (
    <span
      className={cn(
        "flex min-w-0 items-start gap-1.5 text-xs leading-4",
        fact.attention === null
          ? plain
          : cn("font-medium", WORK_ATTENTION_CLASS[fact.attention]),
      )}
      data-work-slip-fact=""
    >
      {fact.icon === null ? null : (
        <Icon
          name={fact.icon}
          aria-hidden="true"
          className="mt-0.5 size-3 shrink-0"
        />
      )}
      <span className="min-w-0">{fact.text}</span>
    </span>
  );
}

/** Work in hand: the state, the title, and a second line only for an exception. */
function SlipCard({
  item,
  fact,
  compact,
  currentUserId,
  selected,
}: {
  item: WorkItem;
  fact: SlipFact | null;
  compact: boolean;
  currentUserId: string | null;
  selected: boolean;
}) {
  const urgent = item.priority === "urgent";

  // INVARIANT: a review request waits on the viewer and a repository on the workspace owner; only failing checks wait on the item's owner.
  const waitsOn =
    fact?.attention === "failing" &&
    currentUserId !== null &&
    item.owner !== null &&
    item.owner.userId !== currentUserId
      ? item.owner
      : null;

  return (
    <>
      <div className="flex min-w-0 items-start gap-2 bg-inherit">
        <SlipDot item={item} />
        <div className="relative min-w-0 flex-1 bg-inherit text-sm leading-snug">
          <p
            title={item.title}
            className={cn(
              "font-medium text-foreground",
              compact ? "truncate" : "line-clamp-2",
              waitsOn === null &&
                (item.delegate?.providerId
                  ? "pointer-coarse:pr-12"
                  : "pointer-coarse:pr-9"),
            )}
          >
            {item.title}
          </p>
          {waitsOn === null ? (
            // INVARIANT: the peek lies over the title's end on the card's own colour, so a title gets the full width and never rewraps on hover.
            <span
              className={cn(
                PEEK_CLASS,
                "absolute bottom-0 right-0 h-[1.375em] bg-inherit pl-4 text-sm [mask-image:linear-gradient(to_right,transparent,black_12px)]",
              )}
              data-work-slip-peek=""
            >
              <WorkOwnerMark item={item} />
            </span>
          ) : null}
        </div>
        {urgent ? (
          <span className="flex h-[1.375em] shrink-0 items-center text-sm">
            <PriorityIcon priority="urgent" variant="outline" />
          </span>
        ) : null}
      </div>
      {fact === null ? null : (
        <div className="mt-1 flex min-w-0 items-start justify-between gap-2 pl-5">
          <SlipFactLine fact={fact} selected={selected} />
          {waitsOn === null ? null : (
            <span
              className="flex min-w-0 max-w-1/2 items-center gap-1.5 text-xs text-foreground"
              data-work-slip-owner=""
            >
              <span
                aria-hidden="true"
                title={waitsOn.displayName}
                className="min-w-0 truncate @max-[320px]/work-lane:hidden"
              >
                {waitsOn.displayName}
              </span>
              <WorkOwnerMark item={{ ...item, delegate: null }} />
            </span>
          )}
        </div>
      )}
    </>
  );
}

/** The tone every item of a settled stage shares, so a mark only appears on the odd one out. */
const SETTLED_TONE: Partial<Record<WorkStage, StatusTone>> = {
  merged: "neutral",
  live: "result",
  done: "success",
};

/** Finished work: one quiet line, with its key and age on request. */
function SlipRow({
  item,
  fact,
  now,
  selected,
}: {
  item: WorkItem;
  fact: SlipFact | null;
  now: number;
  selected: boolean;
}) {
  const age = shortAge(
    (item.stage === "live" ? item.deploy.liveAt : null) ??
      item.stageAt ??
      item.updatedAt,
    now,
  );

  return (
    <div className="flex min-w-0 items-start gap-2">
      {slipTone(item).tone === SETTLED_TONE[item.stage] ? null : (
        <SlipDot item={item} />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-start gap-2">
          <p
            title={item.title}
            className={cn(
              "min-w-0 flex-1 truncate text-sm leading-snug group-hover/slip:text-foreground group-focus-visible/slip:text-foreground",
              selected ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {item.title}
          </p>
          <span className={PEEK_CLASS} data-work-slip-peek="">
            <span className="tabular-nums">{item.key}</span>
            {age === "" ? null : (
              <span className="tabular-nums @max-[280px]/work-lane:hidden">
                {age}
              </span>
            )}
          </span>
        </div>
        {fact === null ? null : (
          <SlipFactLine fact={fact} selected={selected} />
        )}
      </div>
    </div>
  );
}

function slipSurface(
  settled: boolean,
  attention: WorkAttentionKind | null,
  selected: boolean,
): string {
  const edge = selected
    ? "forced-colors:border-2 forced-colors:border-[Highlight]"
    : "forced-colors:border forced-colors:border-[CanvasText]";

  if (settled)
    return selected ? cn("bg-surface-selected", edge) : "hover:bg-state-hover";

  if (selected)
    return cn(
      attention === null
        ? `${SELECTED_CARD_CLASS} ring-1 ring-surface-selected-border`
        : `${CARD_TINT_CLASS[attention]} ring-[1.5px] ring-foreground`,
      edge,
    );

  return cn(
    "ring-border-hairline hover:shadow-sm hover:ring-1",
    attention === null
      ? "bg-surface-elevated shadow-xs"
      : CARD_TINT_CLASS[attention],
    edge,
  );
}

export interface WorkSlipProps {
  item: WorkItem;
  now: number;
  density: WorkDensity;
  /** Null until the session loads; a card showing someone else's failing checks names its owner. */
  currentUserId: string | null;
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
  currentUserId,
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
  const fact = slipFact(item, now);
  const settled = settledStage(item.stage);
  const compact = density === "compact";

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
          "group/slip relative block w-full focus-visible:z-10 min-w-0 cursor-default select-none px-2.5 text-left pointer-coarse:min-h-11 pointer-coarse:py-3",
          settled ? "rounded-lg" : "rounded-[10px]",
          settled || compact ? "py-1.5" : "pb-2.5 pt-[9px]",
          slipSurface(settled, fact?.attention ?? null, selected),
          dragging && "opacity-50",
          WORK_FOCUS_RING_CLASS,
        )}
      >
        {settled ? (
          <SlipRow item={item} fact={fact} now={now} selected={selected} />
        ) : (
          <SlipCard
            item={item}
            fact={fact}
            compact={compact}
            currentUserId={currentUserId}
            selected={selected}
          />
        )}
        {children}
      </div>
    </ResponsiveContextMenu>
  );
}

export function WorkSlipSkeleton({
  density,
  stage,
}: {
  density: WorkDensity;
  stage: WorkStage;
}) {
  if (settledStage(stage))
    return (
      <div aria-hidden="true" className="px-2.5 py-1.5">
        <div className="flex h-[1.375em] items-center text-sm">
          <Skeleton className="h-3 w-3/4" />
        </div>
      </div>
    );

  return (
    <div
      aria-hidden="true"
      className={cn(
        "rounded-[10px] bg-surface-elevated px-2.5 shadow-xs",
        density === "compact" ? "py-1.5" : "pb-2.5 pt-[9px]",
      )}
    >
      <div className="flex h-[1.375em] items-center gap-2 text-sm">
        <Skeleton className="size-3 rounded-full" />
        <Skeleton className="h-3 w-3/4" />
      </div>
    </div>
  );
}
