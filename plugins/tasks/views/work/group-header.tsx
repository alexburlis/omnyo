import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Progress } from "@/components/ui/progress";
import { SECTION_COUNT_CLASS } from "@/components/ui/section-header";
import { cn } from "@/lib/utils";
import {
  MILESTONE_COPY,
  itemsCountLabel,
  milestoneProgressLabel,
} from "./copy";
import { WorkGlyph } from "./icons";
import {
  milestoneOverdue,
  shortTargetDate,
  type WorkGroup,
  type WorkMilestoneInfo,
} from "./model";
import { personInitials } from "./people";

/** Done over total as a thin bar, its fraction spoken in the label. */
export function MilestoneProgress({
  milestone,
  className,
}: {
  milestone: Pick<WorkMilestoneInfo, "total" | "done">;
  className?: string;
}) {
  const percent =
    milestone.total === 0
      ? 0
      : Math.round((milestone.done / milestone.total) * 100);

  return (
    <span
      className={cn("flex shrink-0 items-center gap-1.5", className)}
      data-work-milestone-progress=""
    >
      <Progress
        value={percent}
        aria-label={milestoneProgressLabel(milestone.done, milestone.total)}
        className="h-1 w-8"
      />
      <span aria-hidden="true" className="tabular-nums">
        {milestone.done}/{milestone.total}
      </span>
    </span>
  );
}

/** The short target date; overdue unfinished milestones take the attention colour. */
export function MilestoneDate({
  milestone,
  now,
}: {
  milestone: Pick<WorkMilestoneInfo, "targetDate" | "total" | "done">;
  now: number;
}) {
  if (milestone.targetDate === null) return null;
  const overdue = milestoneOverdue(milestone, now);
  const date = shortTargetDate(milestone.targetDate, now);

  return (
    <span
      className={cn(
        "shrink-0 tabular-nums",
        overdue ? "text-attention-text" : "text-muted-foreground",
      )}
      data-work-milestone-date=""
    >
      {date}
      {overdue ? (
        <span className="sr-only">, {MILESTONE_COPY.overdue}</span>
      ) : null}
    </span>
  );
}

/** A group's heading row: its mark, name and item count, with progress and date for milestones. */
export function WorkGroupHeader({
  group,
  count,
  now,
  id,
  className,
}: {
  group: WorkGroup;
  count: number;
  now: number;
  id?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-8 min-w-0 items-center gap-2 text-xs text-muted-foreground",
        className,
      )}
      data-work-group-header={group.key}
    >
      {group.kind === "milestone" && !group.key.endsWith(":none") ? (
        <WorkGlyph name="milestone" className="size-3 shrink-0" />
      ) : null}
      {group.kind === "project" && group.color !== null ? (
        <span
          aria-hidden="true"
          className="size-2.5 shrink-0 rounded-sm"
          style={{ backgroundColor: group.color }}
        />
      ) : null}
      {group.kind === "owner" ? (
        <Avatar className="size-4">
          {group.owner?.avatarUrl ? (
            <AvatarImage src={group.owner.avatarUrl} alt="" />
          ) : null}
          <AvatarFallback className="text-2xs font-medium">
            {group.owner ? personInitials(group.owner.displayName) : "–"}
          </AvatarFallback>
        </Avatar>
      ) : null}
      <h3
        id={id}
        className="min-w-0 truncate text-xs font-semibold text-foreground"
      >
        {group.label}
      </h3>
      <span className={SECTION_COUNT_CLASS}>
        <span aria-hidden="true">{count}</span>
        <span className="sr-only">{itemsCountLabel(count)}</span>
      </span>
      {group.milestone ? (
        <>
          <MilestoneProgress milestone={group.milestone} />
          <MilestoneDate milestone={group.milestone} now={now} />
        </>
      ) : null}
    </div>
  );
}
