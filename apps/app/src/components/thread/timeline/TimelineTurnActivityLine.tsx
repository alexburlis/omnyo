import { useInterfaceOption, useMinimalist } from "@/lib/interface-detail";
import { Fragment } from "react";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { formatLocalTimestamp } from "@/lib/local-time";
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import { assertNever, type TimelineViewTurnRow } from "@omnyo/thread-view";
import { DiffStatsTally } from "@/components/ui/diff-stats-tally.js";
import { timelineWorkResult } from "./timeline-work-result";
import { formatShortMessageTime } from "./MessageActionBar";
import {
  buildTurnActivityLine,
  type TurnOutcome,
} from "./timeline-turn-activity";

const NOTE_CLASS_NAME = "shrink-0 whitespace-nowrap text-xs";

function receiptTimeLabel(completedAt: number, now: number): string {
  const label = formatShortMessageTime(completedAt, new Date(now));

  return label === "now" ? "just now" : label;
}

function ReceiptTime({ completedAt }: { completedAt: number }) {
  const now = useMinuteNow();
  const date = new Date(completedAt);

  return (
    <span
      className={`${NOTE_CLASS_NAME} text-timeline-figure`}
      data-turn-receipt-time=""
    >
      <time
        dateTime={date.toISOString()}
        title={formatLocalTimestamp(date, "fullShort")}
      >
        {receiptTimeLabel(completedAt, now)}
      </time>
    </span>
  );
}

const OUTCOME_GLYPH: Record<
  TurnOutcome,
  { icon: IconName; className: string }
> = {
  clean: {
    icon: "CircleCheck",
    className: "text-muted-foreground",
  },
  recovered: {
    icon: "AlertCircle",
    className: "text-warning-text",
  },
  failed: {
    icon: "CircleX",
    className: "text-destructive-text",
  },
  stopped: {
    icon: "CircleX",
    className: "text-subtle-foreground",
  },
};

function outcomeNote(
  outcome: TurnOutcome,
  failureCount: number,
): { text: string; className: string } | null {
  switch (outcome) {
    case "clean":
      return null;
    case "recovered":
      return {
        text:
          failureCount === 1
            ? "1 step failed along the way"
            : `${failureCount} steps failed along the way`,
        className: "text-warning-text",
      };
    case "failed":
      return {
        text: "ended with an error",
        className: "text-destructive-text",
      };
    case "stopped":
      return { text: "stopped", className: "text-subtle-foreground" };
    default:
      return assertNever(outcome);
  }
}

function activitySummary(row: TimelineViewTurnRow) {
  if (row.turnGroup) return `${row.turnGroup.turnCount} turns`;
  const last = row.children?.at(-1);

  const step =
    last?.kind === "bundle-summary" || last?.kind === "step-summary"
      ? last.children.at(-1)
      : last;

  if (
    step?.kind === "work" &&
    step.workKind === "command" &&
    step.exitCode === 0
  ) {
    const result = timelineWorkResult(step);

    if (result?.tone === "positive") return result.label;
  }

  const files = row.activity?.files ?? 0;

  if (files > 0) return `${files} ${files === 1 ? "file" : "files"}`;
  const commands = row.activity?.commands ?? 0;

  return commands > 0
    ? `${commands} ${commands === 1 ? "command" : "commands"}`
    : "Activity";
}

export function TimelineTurnActivityLine({
  row,
  recovered = false,
}: {
  row: TimelineViewTurnRow;
  recovered?: boolean;
}) {
  const minimalist = useMinimalist();
  const changes = useInterfaceOption("changes");
  const completedAt = useInterfaceOption("completedAt");
  const summarizeTurn = !useInterfaceOption("turnTime");

  const { duration, failureCount, outcome, warningCount, diffStats } =
    buildTurnActivityLine(row);

  const glyph = OUTCOME_GLYPH[recovered ? "clean" : outcome];

  const note = recovered
    ? { text: "Recovered", className: "text-muted-foreground" }
    : outcomeNote(outcome, failureCount);

  const summary =
    !minimalist && summarizeTurn && outcome === "clean" && warningCount === 0
      ? activitySummary(row)
      : "Activity";

  const parts = [
    <span key="verb" className="shrink-0 text-subtle-foreground">
      {summarizeTurn ? summary : duration === null ? "Worked" : "Worked for"}
    </span>,
    summarizeTurn || duration === null ? null : (
      <span
        key="duration"
        className="shrink-0 tabular-nums text-subtle-foreground"
      >
        {duration}
      </span>
    ),
    note === null ? null : (
      <span
        key="outcome"
        className={`min-w-0 truncate text-xs ${note.className}`}
        data-turn-outcome-note=""
      >
        <span aria-hidden="true">· </span>
        {note.text}
      </span>
    ),
    warningCount > 0 && outcome !== "failed" ? (
      <span
        key="warnings"
        className={`${NOTE_CLASS_NAME} text-subtle-foreground`}
      >
        {warningCount === 1 ? "1 warning" : `${warningCount} warnings`}
      </span>
    ) : null,
  ].filter((part) => part !== null);

  return (
    <span
      className="inline-flex min-w-0 max-w-full items-baseline gap-1.5 overflow-hidden whitespace-nowrap text-sm leading-5"
      data-timeline-turn-activity=""
      data-turn-outcome={recovered ? "recovered" : outcome}
    >
      {minimalist && outcome === "clean" && warningCount === 0 ? null : (
        <Icon
          name={glyph.icon}
          aria-hidden="true"
          className={`size-3.5 shrink-0 self-center ${glyph.className}`}
        />
      )}
      {parts.map((part, index) => (
        <Fragment key={part.key}>
          {index > 0 ? " " : null}
          {part}
        </Fragment>
      ))}
      {(changes || completedAt) && outcome === "clean" && warningCount === 0 ? (
        <TurnMetadata
          diffStats={changes ? diffStats : null}
          completedAt={completedAt ? row.completedAt : null}
        />
      ) : null}
    </span>
  );
}

export function TimelineTurnActivityTooltip({
  row,
}: {
  row: TimelineViewTurnRow;
}) {
  const { diffStats } = buildTurnActivityLine(row);

  return <TurnMetadata diffStats={diffStats} completedAt={row.completedAt} />;
}

function TurnMetadata({
  diffStats,
  completedAt,
}: {
  diffStats: ReturnType<typeof buildTurnActivityLine>["diffStats"];
  completedAt: number | null;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {diffStats === null ? null : (
        <DiffStatsTally
          insertions={diffStats.added}
          deletions={diffStats.removed}
          hideZero
          className="text-xs tabular-nums"
        />
      )}
      {completedAt === null ? null : <ReceiptTime completedAt={completedAt} />}
    </span>
  );
}
