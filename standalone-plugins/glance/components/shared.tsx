import type { ReactNode } from "react";
import { experimental_Icon as Icon, experimental_useSidebarThreads } from "@omnyo/plugin-sdk/app";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import type { CardPhase, FactTone } from "../contract";
import type { GlanceKind } from "./glance-model";
import type { PresentationStatus } from "./presentation";
import type { Readiness } from "./readiness";
import { readyLabel } from "./overview";

export const statusLabels: Record<PresentationStatus, string> = {
  "needs-you": "Needs you",
  blocked: "Blocked",
  working: "Working",
  done: "Done",
  finished: "Finished",
  unassessed: "Unassessed",
  waiting: "Waiting",
  open: "Open",
  idle: "Idle",
  unknown: "Unknown",
  failed: "Failed",
};

export const statusTones: Record<PresentationStatus, StatusTone> = {
  "needs-you": "warning",
  blocked: "error",
  working: "active",
  done: "success",
  finished: "success",
  unassessed: "neutral",
  waiting: "pending",
  open: "neutral",
  idle: "neutral",
  unknown: "neutral",
  failed: "error",
};

export const toneClasses: Record<FactTone, string> = {
  neutral: "text-foreground",
  positive: "text-success-foreground",
  warning: "text-warning-text",
  negative: "text-destructive-text",
  info: "text-primary",
  muted: "text-muted-foreground",
};

export function StaleStatus({ stale }: { stale: boolean }) {
  return stale ? (
    <span className="text-xs text-muted-foreground" role="status">
      Status stale
    </span>
  ) : null;
}

export const phaseLabels: Record<Exclude<CardPhase, "done">, string> = {
  investigate: "Investigating",
  build: "Building",
  test: "Testing",
  ship: "Shipping",
};

export function GlanceStatusMark({ kind }: { kind: GlanceKind }) {
  switch (kind) {
    case "working":
    case "waiting":
      return (
        <span
          data-glance-mark={kind}
          aria-hidden="true"
          className="flex size-3.5 shrink-0 items-center justify-center"
        >
          <StatusDot tone={kind === "working" ? "active" : "pending"} spin={kind === "working"} />
        </span>
      );
    case "needs-you":
      return (
        <span data-glance-mark={kind} aria-hidden="true" className="inline-flex shrink-0">
          <StatusDot tone="warning" />
        </span>
      );

    case "blocked":
      return (
        <Icon
          name="Unavailable"
          data-glance-mark={kind}
          className="size-3.5 text-destructive-text"
          aria-hidden="true"
        />
      );

    case "failed":
    case "done":
      return (
        <span data-glance-mark={kind} aria-hidden="true" className="inline-flex shrink-0">
          <StatusDot tone={kind === "failed" ? "error" : "success"} />
        </span>
      );

    case "ready-to-archive":
      return (
        <Icon
          name="Archive"
          data-glance-mark={kind}
          className="size-3.5 text-muted-foreground"
          aria-hidden="true"
        />
      );

    case "idle":
      return (
        <span
          data-glance-mark={kind}
          aria-hidden="true"
          className="size-1.5 rounded-full bg-subtle-foreground/60"
        />
      );
  }
}

export { readyLabel };

export interface NextLine {
  text: string;
  tone: FactTone;
  icon: "Archive" | null;
}

export interface NextSource {
  status: PresentationStatus;
  blocker: string | null;
  next: string | null;
}

const doneLines: Record<Exclude<Readiness, "ready">, NextLine | null> = {
  "not-ready": null,
  unavailable: { text: "Archive status unavailable", tone: "muted", icon: null },
  absent: null,
  loading: null,
};

export function nextLines(card: NextSource, readiness: Readiness): NextLine[] {
  if (readiness === "ready") return [{ text: readyLabel, tone: "positive", icon: "Archive" }];

  const lines: NextLine[] = [];

  if (card.status === "blocked" && card.blocker !== null)
    lines.push({ text: card.blocker, tone: "negative", icon: null });

  if (card.next !== null) lines.push({ text: card.next, tone: "neutral", icon: null });
  else if (card.status === "done") {
    const line = doneLines[readiness];

    if (line !== null) lines.push(line);
  }

  return lines;
}

interface RowProps {
  label: string;
  children: ReactNode;
}

export function Row({ label, children }: RowProps) {
  return (
    <>
      <dt className="pt-0.5 text-2xs font-medium uppercase tracking-wide text-subtle-foreground">
        {label}
      </dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function GoalRow({ goal }: { goal: string }) {
  return (
    <Row label="Goal">
      <span className="text-muted-foreground">{goal}</span>
    </Row>
  );
}

function ThreadGoalRow({ threadId }: { threadId: string }) {
  const { threads } = experimental_useSidebarThreads();
  const title = threads.find((thread) => thread.id === threadId)?.displayTitle;

  return title === undefined ? null : <GoalRow goal={title} />;
}

interface SummaryRowsProps {
  goal: string | null;
  goalThreadId: string | null;
  headline: string;
  next: NextLine[];
}

export function SummaryRows({ goal, goalThreadId, headline, next }: SummaryRowsProps) {
  return (
    <dl className="grid grid-cols-[2.75rem_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5 text-sm">
      {goal !== null ? (
        <GoalRow goal={goal} />
      ) : goalThreadId === null ? null : (
        <ThreadGoalRow threadId={goalThreadId} />
      )}
      <Row label="Now">
        <span className="font-medium">{headline}</span>
      </Row>
      {next.length === 0 ? null : (
        <Row label="Next">
          {next.map((line) => (
            <span
              key={line.text}
              className={`flex min-w-0 items-baseline gap-1.5 ${toneClasses[line.tone]}`}
            >
              {line.icon === null ? null : (
                <Icon
                  name={line.icon}
                  className="size-3.5 shrink-0 translate-y-0.5"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0">{line.text}</span>
            </span>
          ))}
        </Row>
      )}
    </dl>
  );
}
