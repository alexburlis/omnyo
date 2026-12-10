import { cn } from "@omnyo/shared-ui/lib/utils";
import type { ThreadTimelinePendingTodos } from "@omnyo/domain";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow.js";
import { TimelineReasoningDetail } from "./TimelineReasoningDetail.js";
import { TimelineTitleView } from "./TimelineTitleView.js";
import {
  TIMELINE_INDICATOR_ROW_CLASS,
  TimelineWorkingDot,
  TimelineWorkingStatus,
} from "./TimelineStatusIndicator.js";
import { useSecondTick } from "@/hooks/useSecondTick";
import {
  buildReasoningPreviewSnippet,
  type TimelineTitle,
} from "@omnyo/thread-view";

interface TimelineWorkingIndicatorProps {
  label?: string;
  isThinking?: boolean;
  details?: string;
  reasoningId?: string;
  startedAt?: number;
  statusInComposer?: boolean;
  pendingTodos?: ThreadTimelinePendingTodos | null;
}

function formatElapsedCompact(seconds: number): string {
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function WorkingTodoStepMarker({
  status,
}: {
  status: ThreadTimelinePendingTodos["items"][number]["status"];
}) {
  const statusLabel =
    status === "completed"
      ? "Completed: "
      : status === "in_progress"
        ? "In progress: "
        : "Pending: ";

  return (
    <>
      <span className="sr-only">{statusLabel}</span>
      {status === "completed" ? (
        <span
          aria-hidden="true"
          className="w-3 shrink-0 text-center font-semibold text-success-foreground"
        >
          ✓
        </span>
      ) : status === "in_progress" ? (
        <span
          aria-hidden="true"
          className="flex w-3 shrink-0 items-center justify-center"
        >
          <span className="size-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
        </span>
      ) : (
        <span
          aria-hidden="true"
          className="flex w-3 shrink-0 items-center justify-center"
        >
          <span className="size-1.5 rounded-full border border-muted-foreground/75 bg-transparent" />
        </span>
      )}
    </>
  );
}

export function TimelineWorkingIndicator({
  label,
  isThinking = false,
  details,
  reasoningId,
  startedAt,
  statusInComposer = false,
  pendingTodos = null,
}: TimelineWorkingIndicatorProps) {
  const now = useSecondTick();
  const resolvedLabel = label ?? (isThinking ? "Thinking…" : "Working...");

  const elapsed =
    startedAt === undefined
      ? null
      : Math.max(0, Math.floor((now - startedAt) / 1000));

  const elapsedText = elapsed === null ? null : formatElapsedCompact(elapsed);

  const displayLabel =
    elapsedText === null ? resolvedLabel : `${resolvedLabel} · ${elapsedText}`;

  const hasDetails = (details?.trim().length ?? 0) > 0;
  const todoItems = pendingTodos?.items ?? [];
  const hasTodoSteps = todoItems.length > 0;

  if (statusInComposer && !hasDetails && !hasTodoSteps) return null;

  if (hasTodoSteps) {
    const completedCount = todoItems.filter(
      (item) => item.status === "completed",
    ).length;

    const activeStepText =
      todoItems.find((item) => item.status === "in_progress")?.text ?? null;

    const thinkingSnippet = buildReasoningPreviewSnippet(details);
    const headlineDetail = thinkingSnippet ?? activeStepText ?? resolvedLabel;
    const stepSummaryText = `${completedCount}/${todoItems.length} steps · ${headlineDetail}`;

    const stepTitle: TimelineTitle = {
      segments: [
        { text: stepSummaryText, em: false, shimmer: true, truncate: true },
      ],
      decorations: [],
      tone: "default",
      action: null,
      plain: stepSummaryText,
    };

    const headerRow = (
      <span className="flex w-full min-w-0 items-center justify-between gap-2">
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
          <TimelineWorkingDot />
          <TimelineTitleView title={stepTitle} />
        </span>
        {elapsedText === null ? null : (
          <span
            aria-hidden="true"
            className="shrink-0 text-xs tabular-nums text-muted-foreground"
          >
            {elapsedText}
          </span>
        )}
      </span>
    );

    return (
      <div className="mt-2 rounded-2xl border border-border-hairline bg-timeline-accent/10 px-4 py-2">
        {statusInComposer ? null : (
          <span role="status" aria-live="polite" className="sr-only">
            {`${completedCount} of ${todoItems.length} steps completed: ${activeStepText ?? resolvedLabel}`}
          </span>
        )}
        {hasDetails ? (
          <ExpandableTimelineRow
            expansionKey={reasoningId}
            expandable
            autoExpanded={false}
            horizontalPadding="flush"
            headerClassName={TIMELINE_INDICATOR_ROW_CLASS}
            title={stepTitle}
            titleContent={headerRow}
            renderBody={() => <TimelineReasoningDetail text={details ?? ""} />}
          />
        ) : (
          <div className={cn("flex", TIMELINE_INDICATOR_ROW_CLASS)}>
            {headerRow}
          </div>
        )}
        <ul
          data-testid="timeline-working-steps"
          className="mt-1 space-y-1 text-xs"
        >
          {todoItems.map((item, index) => (
            <li
              key={item.id}
              data-working-step-status={item.status}
              className="flex min-w-0 items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                className="w-3.5 shrink-0 select-none text-subtle-foreground"
              >
                {index === 0 ? "⎿" : ""}
              </span>
              <WorkingTodoStepMarker status={item.status} />
              <span
                className={cn(
                  "min-w-0 truncate",
                  item.status === "in_progress"
                    ? "font-medium text-amber-600 dark:text-amber-300"
                    : item.status === "completed"
                      ? "text-subtle-foreground"
                      : "text-muted-foreground",
                )}
              >
                {item.text}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (isThinking || hasDetails) {
    const title: TimelineTitle = {
      segments: [
        { text: displayLabel, em: false, shimmer: true, truncate: true },
      ],
      decorations: [],
      tone: "default",
      action: null,
      plain: displayLabel,
    };

    return (
      <div className="mt-2 rounded-2xl border border-border-hairline bg-timeline-accent/10 px-4 py-2">
        {statusInComposer ? null : (
          <span role="status" aria-live="polite" className="sr-only">
            {`Status: ${resolvedLabel}`}
          </span>
        )}
        <ExpandableTimelineRow
          expansionKey={reasoningId}
          expandable={hasDetails}
          autoExpanded={hasDetails}
          horizontalPadding="flush"
          headerClassName={TIMELINE_INDICATOR_ROW_CLASS}
          title={title}
          titleContent={
            statusInComposer ? (
              <TimelineTitleView title={title} />
            ) : (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                <TimelineWorkingDot />
                <TimelineTitleView title={title} />
              </span>
            )
          }
          renderBody={() => <TimelineReasoningDetail text={details ?? ""} />}
        />
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-2xl border border-border-hairline bg-timeline-accent/10 px-4 py-2">
      <span role="status" aria-live="polite" className="sr-only">
        {`Status: ${resolvedLabel}`}
      </span>
      <TimelineWorkingStatus label={displayLabel} />
    </div>
  );
}
