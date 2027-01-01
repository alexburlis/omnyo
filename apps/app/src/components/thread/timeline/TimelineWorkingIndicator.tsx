import { useAtomValue } from "jotai";
import {
  minimalistLiveActivityAtom,
  useInterfaceOption,
} from "@/lib/interface-detail";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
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
  className?: string;
  label?: string;
  isThinking?: boolean;
  details?: string;
  reasoningId?: string;
  startedAt?: number;
  pendingTodos?: ThreadTimelinePendingTodos | null;
}

export function formatElapsedCompact(seconds: number): string {
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

type WorkingStepStatus = ThreadTimelinePendingTodos["items"][number]["status"];

const WORKING_STEP_MARK: Record<
  WorkingStepStatus,
  { tone: StatusTone; label: string }
> = {
  completed: { tone: "success", label: "Completed: " },
  in_progress: { tone: "active", label: "In progress: " },
  pending: { tone: "pending", label: "Pending: " },
};

export function WorkingTodoStepMarker({
  status,
}: {
  status: WorkingStepStatus;
}) {
  const { tone, label } = WORKING_STEP_MARK[status];

  return (
    <>
      <span className="sr-only">{label}</span>
      <StatusDot tone={tone} spin={tone === "active"} />
    </>
  );
}

export function WorkingTodoChecklist({
  items,
  className,
  expanded = false,
}: {
  expanded?: boolean;
  items: ThreadTimelinePendingTodos["items"];
  className?: string;
}) {
  return (
    <ul
      data-testid="timeline-working-steps"
      className={cn("mt-1 space-y-1 text-xs", className)}
    >
      {items.map((item, index) => (
        <li
          key={item.id}
          data-working-step-status={item.status}
          className="flex min-w-0 items-center gap-1.5"
        >
          {!expanded && (
            <span
              aria-hidden="true"
              className="w-3.5 shrink-0 select-none text-subtle-foreground"
            >
              {index === 0 ? "⎿" : ""}
            </span>
          )}
          <WorkingTodoStepMarker status={item.status} />
          <span
            className={cn(
              "min-w-0",
              expanded ? "wrap-anywhere" : "truncate",
              item.status === "in_progress"
                ? "font-medium text-foreground"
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
  );
}

function formatElapsedFromStart(now: number, startedAt: number): string {
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));

  return formatElapsedCompact(elapsed);
}

export function LiveElapsedText({ startedAt }: { startedAt: number }) {
  const now = useSecondTick();

  return <>{formatElapsedFromStart(now, startedAt)}</>;
}

function LiveWorkingTitleRow({
  resolvedLabel,
  startedAt,
}: {
  resolvedLabel: string;
  startedAt: number;
}) {
  const now = useSecondTick();
  const displayLabel = `${resolvedLabel} · ${formatElapsedFromStart(now, startedAt)}`;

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
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <TimelineWorkingDot />
      <TimelineTitleView title={title} />
    </span>
  );
}

function LiveTimelineWorkingStatus({
  resolvedLabel,
  startedAt,
}: {
  resolvedLabel: string;
  startedAt: number;
}) {
  const now = useSecondTick();

  return (
    <TimelineWorkingStatus
      label={`${resolvedLabel} · ${formatElapsedFromStart(now, startedAt)}`}
    />
  );
}

export function TimelineWorkingIndicator({
  className,
  label,
  isThinking = false,
  details,
  reasoningId,
  startedAt: start,
  pendingTodos = null,
}: TimelineWorkingIndicatorProps) {
  const cardClassName = cn(
    "mt-2 rounded-2xl border border-border-hairline bg-timeline-accent/10 px-4 py-2",
    className,
  );

  const startedAt = useInterfaceOption("workingTime") ? start : undefined;
  const minimalistLiveActivity = useAtomValue(minimalistLiveActivityAtom);
  const resolvedLabel = label ?? (isThinking ? "Thinking…" : "Working...");

  const hasDetails = (details?.trim().length ?? 0) > 0;
  const todoItems = pendingTodos?.items ?? [];
  const hasTodoSteps = todoItems.length > 0;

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
        {startedAt === undefined ? null : (
          <span
            aria-hidden="true"
            className="shrink-0 text-xs tabular-nums text-muted-foreground"
          >
            <LiveElapsedText startedAt={startedAt} />
          </span>
        )}
      </span>
    );

    const checklist = <WorkingTodoChecklist items={todoItems} />;

    return (
      <div className={cardClassName}>
        <span role="status" aria-live="polite" className="sr-only">
          {`${completedCount} of ${todoItems.length} steps completed: ${activeStepText ?? resolvedLabel}`}
        </span>
        {hasDetails || minimalistLiveActivity ? (
          <ExpandableTimelineRow
            expansionKey={reasoningId}
            expandable
            autoExpanded={false}
            horizontalPadding="flush"
            headerClassName={TIMELINE_INDICATOR_ROW_CLASS}
            title={stepTitle}
            titleContent={headerRow}
            renderBody={() => (
              <>
                {hasDetails ? (
                  <TimelineReasoningDetail text={details ?? ""} />
                ) : null}
                {minimalistLiveActivity ? checklist : null}
              </>
            )}
          />
        ) : (
          <div className={cn("flex", TIMELINE_INDICATOR_ROW_CLASS)}>
            {headerRow}
          </div>
        )}
        {minimalistLiveActivity ? null : checklist}
      </div>
    );
  }

  if (isThinking || hasDetails) {
    const title: TimelineTitle = {
      segments: [
        { text: resolvedLabel, em: false, shimmer: true, truncate: true },
      ],
      decorations: [],
      tone: "default",
      action: null,
      plain: resolvedLabel,
    };

    return (
      <div className={cardClassName}>
        <span role="status" aria-live="polite" className="sr-only">
          {`Status: ${resolvedLabel}`}
        </span>
        <ExpandableTimelineRow
          expansionKey={reasoningId}
          expandable={hasDetails}
          autoExpanded={hasDetails && !minimalistLiveActivity}
          horizontalPadding="flush"
          headerClassName={TIMELINE_INDICATOR_ROW_CLASS}
          title={title}
          titleContent={
            startedAt === undefined ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                <TimelineWorkingDot />
                <TimelineTitleView title={title} />
              </span>
            ) : (
              <LiveWorkingTitleRow
                resolvedLabel={resolvedLabel}
                startedAt={startedAt}
              />
            )
          }
          renderBody={() => <TimelineReasoningDetail text={details ?? ""} />}
        />
      </div>
    );
  }

  return (
    <div className={cardClassName}>
      <span role="status" aria-live="polite" className="sr-only">
        {`Status: ${resolvedLabel}`}
      </span>
      {startedAt === undefined ? (
        <TimelineWorkingStatus label={resolvedLabel} />
      ) : (
        <LiveTimelineWorkingStatus
          resolvedLabel={resolvedLabel}
          startedAt={startedAt}
        />
      )}
    </div>
  );
}
