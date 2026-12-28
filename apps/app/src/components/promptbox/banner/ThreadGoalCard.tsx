import { goalSkillMentions } from "../goal-skills";
import { PromptMentionPill } from "@/components/thread/timeline/ConversationMessageMentions";
import type { ProviderCommand } from "@omnyo/server-contract";
import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import { ComposerPanel } from "../ComposerPanels";
import { useState } from "react";
import type { ThreadTimelineGoal } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { useClearThreadGoal } from "@/hooks/mutations/thread-runtime-mutations";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Progress } from "@omnyo/shared-ui/progress";
import { StatusBadge } from "@omnyo/shared-ui/status-row";

function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${Math.round(seconds)}s`;
  }

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    const rest = Math.round(seconds % 60);

    return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;

  return restMinutes > 0 ? `${hours}h ${restMinutes}m` : `${hours}h`;
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) {
    return `${Math.round(seconds)}s`;
  }

  const minutes = Math.floor(seconds / 60);

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
}

function formatTokenUsage(
  goal: Extract<ThreadTimelineGoal, { tokensUsed: number }>,
): string {
  const used = goal.tokensUsed.toLocaleString();

  if (goal.tokenBudget === null) {
    return `${used} tokens used`;
  }

  return `${used} of ${goal.tokenBudget.toLocaleString()} tokens used`;
}

function budgetPercent(used: number, budget: number): number {
  if (budget <= 0) return 100;

  return Math.min(100, Math.round((used / budget) * 100));
}

const statusLabel = {
  active: "Active",
  paused: "Paused",
  blocked: "Blocked",
  budgetLimited: "Budget limit",
  usageLimited: "Usage limit",
  complete: "Complete",
} satisfies Record<ThreadTimelineGoal["status"], string>;

interface GoalActions {
  commands?: readonly ProviderCommand[];
  pendingStatus?: boolean;
  onStatusChange?: (action: "pause" | "resume") => void;
}

function goalContent(text: string, commands: readonly ProviderCommand[]) {
  const mentions = goalSkillMentions(text, commands);

  if (!mentions.length) return text;

  const parts = [];
  let cursor = 0;

  for (const { start, end, resource } of mentions) {
    parts.push(
      text.slice(cursor, start),
      <PromptMentionPill
        key={start}
        interactive={false}
        resource={resource}
        serializedText={text.slice(start, end)}
      />,
    );
    cursor = end;
  }

  return [...parts, text.slice(cursor)];
}

export function ThreadGoal({
  goal,
  threadId,
  placement,
  activity,
  ...actions
}: GoalActions & {
  goal: ThreadTimelineGoal | null;
  threadId: string;
  placement: "header" | "composer";
  activity?: string | null;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const clearThreadGoal = useClearThreadGoal();

  if (!goal || goal.status === "complete") {
    return null;
  }

  const card = (
    <ThreadGoalCard
      {...actions}
      goal={goal}
      placement={placement}
      activity={activity}
      isClearPending={clearThreadGoal.isPending}
      isExpanded={isExpanded}
      onClearGoal={
        "provider" in goal ||
        (goal.status !== "active" &&
          !(actions.onStatusChange && goal.status === "paused")) ||
        placement === "header"
          ? undefined
          : () => {
              setIsExpanded(false);
              clearThreadGoal.mutate(threadId);
            }
      }
      onExpandedChange={setIsExpanded}
    />
  );

  return placement === "header" ? (
    <div className="absolute right-3 top-2" data-thread-goal="header">
      {card}
    </div>
  ) : (
    card
  );
}

interface ThreadGoalCardProps extends GoalActions {
  placement?: "header" | "composer";
  activity?: string | null;
  className?: string;
  goal: ThreadTimelineGoal | null;
  isClearPending?: boolean;
  isExpanded: boolean;
  onClearGoal?: () => void;
  onExpandedChange: (expanded: boolean) => void;
}

export function ThreadGoalCard({
  placement = "header",
  activity,
  className,
  goal,
  commands = [],
  onStatusChange,
  pendingStatus,
  isClearPending = false,
  isExpanded,
  onClearGoal,
  onExpandedChange,
}: ThreadGoalCardProps) {
  if (!goal || goal.status === "complete") {
    return null;
  }

  const objective = goal.objective.trim();
  const provider = "provider" in goal ? "Claude Code" : "Codex";
  const label = provider + " goal";
  const status = statusLabel[goal.status];
  const current = goal.status === "active" ? activity : null;
  const composer = placement === "composer";

  const accessibleName = [label, status, objective, current]
    .filter(Boolean)
    .join(", ");

  const content = goalContent(objective, commands);

  const control =
    composer && !("provider" in goal) && onStatusChange
      ? goal.status === "paused"
        ? "resume"
        : goal.status === "active"
          ? "pause"
          : null
      : null;

  const details = (
    <>
      <p className="whitespace-pre-wrap px-3.5 pt-3 wrap-anywhere text-sm leading-relaxed text-foreground">
        {objective.length > 0 ? content : "No goal objective."}
      </p>
      {"provider" in goal ? (
        <div className="space-y-1 px-3.5 py-3 text-xs text-muted-foreground">
          <p>
            {goal.iterations}{" "}
            {goal.iterations === 1 ? "iteration" : "iterations"}
          </p>
          {goal.lastReason ? (
            <p className="max-h-32 overflow-auto wrap-anywhere">
              {goal.lastReason}
            </p>
          ) : null}
        </div>
      ) : (
        <dl className="flex flex-wrap gap-x-6 gap-y-1 px-3.5 pb-3 pt-3 text-xs">
          <div className="min-w-0">
            <dt className="text-subtle-foreground">Tokens used</dt>
            <dd className="mt-0.5 wrap-anywhere font-medium tabular-nums text-foreground">
              {goal.tokensUsed.toLocaleString()}
              {goal.tokenBudget === null ? null : (
                <span className="font-normal text-muted-foreground">
                  {` of ${goal.tokenBudget.toLocaleString()}`}
                </span>
              )}
            </dd>
            {goal.tokenBudget === null ? null : (
              <Progress
                aria-label={formatTokenUsage(goal)}
                className="mt-1.5 h-1"
                value={budgetPercent(goal.tokensUsed, goal.tokenBudget)}
              />
            )}
          </div>
          <div className="min-w-0">
            <dt className="text-subtle-foreground">Time spent</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-foreground">
              {formatDuration(goal.timeUsedSeconds)}
            </dd>
          </div>
        </dl>
      )}
      {composer && !onClearGoal && !control ? (
        <p className="px-3.5 pb-3 text-xs text-muted-foreground">
          {goal.status === "paused" ? (
            <>
              Send <code>/goal resume</code> to resume.{" "}
            </>
          ) : null}
          Send <code>/goal clear</code> to clear this goal.
        </p>
      ) : null}
      {onClearGoal || control ? (
        <div className="flex flex-wrap justify-end gap-2 border-t border-border-hairline px-3.5 py-2.5">
          {control ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pendingStatus || isClearPending}
              onClick={() => onStatusChange?.(control)}
            >
              {control === "resume" ? "Resume goal" : "Pause goal"}
            </Button>
          ) : null}
          {onClearGoal ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 max-sm:h-11"
              disabled={isClearPending || pendingStatus}
              onClick={onClearGoal}
            >
              {isClearPending ? "Clearing goal…" : "Clear goal"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );

  if (composer)
    return (
      <ComposerPanel
        panelKey="goal"
        title={label}
        label={accessibleName}
        icon={<Icon name="Target" className="size-3.5 shrink-0" aria-hidden />}
        status={
          <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full bg-current",
                goal.status === "active" && "text-timeline-accent",
              )}
            />
            <span data-panel-status-text="" className="truncate">
              {status}
            </span>
          </span>
        }
        summary={
          current && current !== objective
            ? current
            : objective.length > 0
              ? content
              : null
        }
      >
        {details}
        {current && current !== objective ? (
          <p className="px-3.5 pb-2 text-xs text-muted-foreground wrap-anywhere">
            {current}
          </p>
        ) : null}
      </ComposerPanel>
    );

  return (
    <Popover open={isExpanded} onOpenChange={onExpandedChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={accessibleName}
          className={cn(
            "inline-flex h-7 max-w-56 items-center gap-1.5 rounded-full border border-border bg-card/95 px-2.5 text-xs text-foreground shadow-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-sm:h-11 max-sm:px-3",
            CONTROL_PRESS_TRANSITION,
            CONTROL_PRESS_FEEDBACK,
            className,
          )}
        >
          <Icon
            name="Target"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="shrink-0 font-medium">{label}</span>
          <StatusBadge tone={goal.status === "active" ? "active" : "neutral"}>
            {status}
          </StatusBadge>
          {"timeUsedSeconds" in goal ? (
            <span className="tabular-nums text-muted-foreground">
              {formatElapsed(goal.timeUsedSeconds)}
            </span>
          ) : null}
          <Icon
            name="ChevronDown"
            className={cn(
              "size-3 shrink-0 text-muted-foreground",
              DISCLOSURE_CHEVRON_TRANSITION,
              isExpanded && "rotate-180",
            )}
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={FLOATING_PLACEMENT.gap.loose}
        mobileTitle="Goal"
        aria-label="Goal"
        className="w-80 max-w-[calc(100vw-1.5rem)] p-0"
      >
        <div className="flex items-start gap-2.5 px-3.5 pb-2.5 pt-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-state-hover text-foreground">
            <Icon name="Target" className="size-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-foreground">
                {label}
              </span>
              <StatusBadge
                tone={goal.status === "active" ? "active" : "neutral"}
              >
                {status}
              </StatusBadge>
            </div>
            {current ? (
              <p className="mt-0.5 text-xs text-muted-foreground wrap-anywhere">
                {current}
              </p>
            ) : null}
          </div>
        </div>
        {details}
      </PopoverContent>
    </Popover>
  );
}
