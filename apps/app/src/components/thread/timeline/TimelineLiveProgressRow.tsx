import { useAtomValue } from "jotai";
import type { ThreadTimelinePendingTodos } from "@omnyo/domain";
import {
  buildReasoningPreviewSnippet,
  type TimelineTitle,
} from "@omnyo/thread-view";
import { useSecondTick } from "@/hooks/useSecondTick";
import {
  minimalistLiveActivityAtom,
  useInterfaceOption,
} from "@/lib/interface-detail";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow.js";
import { TimelineReasoningDetail } from "./TimelineReasoningDetail.js";
import {
  TimelineLedgerStaticRow,
  TimelineRowDotGlyph,
} from "./TimelineRowHeader.js";
import {
  formatElapsedCompact,
  WorkingTodoChecklist,
} from "./TimelineWorkingIndicator.js";

export interface TimelineLiveProgressRowProps {
  docked?: boolean;
  label?: string;
  isThinking?: boolean;
  details?: string;
  reasoningId?: string;
  startedAt?: number;
  pendingTodos?: ThreadTimelinePendingTodos | null;
}

function LiveElapsedCompact({ startedAt }: { startedAt: number }) {
  const now = useSecondTick();
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));

  return (
    <span
      aria-hidden="true"
      data-timeline-row-figure=""
      className="shrink-0 whitespace-nowrap pl-2 text-xs tabular-nums text-timeline-figure"
    >
      {formatElapsedCompact(elapsed)}
    </span>
  );
}

export function TimelineLiveProgressRow({
  label,
  isThinking = false,
  details,
  reasoningId,
  startedAt: start,
  pendingTodos = null,
}: TimelineLiveProgressRowProps) {
  const startedAt = useInterfaceOption("workingTime") ? start : undefined;
  const minimalistLiveActivity = useAtomValue(minimalistLiveActivityAtom);
  const resolvedLabel = label ?? (isThinking ? "Thinking…" : "Working…");
  const hasDetails = (details?.trim().length ?? 0) > 0;
  const todoItems = pendingTodos?.items ?? [];
  const hasTodoSteps = todoItems.length > 0;

  const figure =
    startedAt === undefined ? null : (
      <LiveElapsedCompact startedAt={startedAt} />
    );

  if (hasTodoSteps) {
    const completedCount = todoItems.filter(
      (item) => item.status === "completed",
    ).length;

    const activeStepText =
      todoItems.find((item) => item.status === "in_progress")?.text ?? null;

    const thinkingSnippet = buildReasoningPreviewSnippet(details);
    const detailText = thinkingSnippet ?? activeStepText ?? resolvedLabel;
    const stepCountText = `${completedCount}/${todoItems.length} steps`;

    const stepTitle: TimelineTitle = {
      segments: [
        { text: stepCountText, em: false, shimmer: true, truncate: false },
        {
          text: `· ${detailText}`,
          em: false,
          shimmer: false,
          truncate: true,
          accent: "subtle",
        },
      ],
      decorations: [],
      tone: "default",
      action: null,
      plain: `${stepCountText} · ${detailText}`,
    };

    return (
      <div data-testid="timeline-live-progress" className="mt-0.5">
        <span role="status" aria-live="polite" className="sr-only">
          {`${completedCount} of ${todoItems.length} steps completed: ${detailText}`}
        </span>
        <ExpandableTimelineRow
          expansionKey={reasoningId ?? "live-todos"}
          expandable
          autoExpanded={!minimalistLiveActivity}
          title={stepTitle}
          ledger={{
            glyph: <TimelineRowDotGlyph state="running" dotKind="work" />,
            figure,
          }}
          renderBody={() => (
            <>
              {hasDetails ? (
                <TimelineReasoningDetail text={details ?? ""} />
              ) : null}
              <WorkingTodoChecklist items={todoItems} className="mt-0" />
            </>
          )}
        />
      </div>
    );
  }

  if (isThinking || hasDetails) {
    const thinkingSnippet = hasDetails
      ? buildReasoningPreviewSnippet(details)
      : null;

    const title: TimelineTitle = {
      segments: [
        { text: resolvedLabel, em: false, shimmer: true, truncate: false },
        ...(thinkingSnippet
          ? [
              {
                text: `· ${thinkingSnippet}`,
                em: false,
                shimmer: false,
                truncate: true,
                accent: "subtle" as const,
              },
            ]
          : []),
      ],
      decorations: [],
      tone: "default",
      action: null,
      plain: thinkingSnippet
        ? `${resolvedLabel} · ${thinkingSnippet}`
        : resolvedLabel,
    };

    if (!hasDetails) {
      return (
        <div data-testid="timeline-live-progress" className="mt-0.5">
          <span role="status" aria-live="polite" className="sr-only">
            {`Status: ${resolvedLabel}`}
          </span>
          <TimelineLedgerStaticRow
            glyph={<TimelineRowDotGlyph state="running" dotKind="thought" />}
            figure={figure}
          >
            <span className="animate-shine">{resolvedLabel}</span>
          </TimelineLedgerStaticRow>
        </div>
      );
    }

    return (
      <div data-testid="timeline-live-progress" className="mt-0.5">
        <span role="status" aria-live="polite" className="sr-only">
          {`Status: ${resolvedLabel}`}
        </span>
        <ExpandableTimelineRow
          expansionKey={reasoningId}
          expandable
          autoExpanded={!minimalistLiveActivity}
          title={title}
          ledger={{
            glyph: <TimelineRowDotGlyph state="running" dotKind="thought" />,
            figure,
          }}
          renderBody={() => <TimelineReasoningDetail text={details ?? ""} />}
        />
      </div>
    );
  }

  return (
    <div data-testid="timeline-live-progress" className="mt-0.5">
      <span role="status" aria-live="polite" className="sr-only">
        {`Status: ${resolvedLabel}`}
      </span>
      <TimelineLedgerStaticRow
        glyph={<TimelineRowDotGlyph state="running" dotKind="work" />}
        figure={figure}
      >
        <span className="animate-shine">{resolvedLabel}</span>
      </TimelineLedgerStaticRow>
    </div>
  );
}
