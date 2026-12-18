import type { ReactNode } from "react";
import { experimental_Icon as Icon, experimental_useSidebarThreads } from "@omnyo/plugin-sdk/app";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";
import type { CardPhase, FactTone } from "../contract";
import type { GlanceKind, GlanceStep } from "./glance-model";
import type { PresentationStatus } from "./presentation";
import type { Readiness } from "./readiness";

export const statusLabels: Record<PresentationStatus, string> = {
  "needs-you": "Needs you",
  blocked: "Blocked",
  working: "Working",
  done: "Done",
  finished: "Finished",
  waiting: "Waiting",
  open: "Open",
  idle: "Idle",
  unknown: "Unknown",
  failed: "Failed",
};

const statusClasses: Record<PresentationStatus, string> = {
  "needs-you": "bg-status-needs-you/16 text-foreground",
  blocked: "bg-destructive/10 text-foreground",
  working: "bg-timeline-accent/10 text-foreground",
  done: "bg-muted text-muted-foreground",
  finished: "bg-muted text-muted-foreground",
  waiting: "bg-muted text-muted-foreground",
  open: "bg-muted text-muted-foreground",
  idle: "bg-muted text-muted-foreground",
  unknown: "bg-muted text-muted-foreground",
  failed: "bg-destructive/10 text-foreground",
};

export const statusTones: Record<PresentationStatus, StatusTone> = {
  "needs-you": "warning",
  blocked: "error",
  working: "active",
  done: "success",
  finished: "success",
  waiting: "pending",
  open: "neutral",
  idle: "neutral",
  unknown: "neutral",
  failed: "error",
};

const phaseFills: Record<PresentationStatus, string> = {
  "needs-you": "bg-status-needs-you",
  blocked: "bg-destructive",
  working: "bg-timeline-accent",
  done: "bg-muted-foreground",
  finished: "bg-muted-foreground",
  waiting: "bg-timeline-accent",
  open: "bg-muted-foreground",
  idle: "bg-muted-foreground",
  unknown: "bg-muted-foreground",
  failed: "bg-destructive",
};

export const toneClasses: Record<FactTone, string> = {
  neutral: "text-foreground",
  positive: "text-success-foreground",
  warning: "text-warning-text",
  negative: "text-destructive-text",
  info: "text-primary",
  muted: "text-muted-foreground",
};

export const GLANCE_PHASES: readonly CardPhase[] = ["investigate", "build", "test", "ship"];

interface StatusChipProps {
  status: PresentationStatus;
}

export function StatusChip({ status }: StatusChipProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium ${statusClasses[status]}`}
    >
      {statusLabels[status]}
    </span>
  );
}

export function StaleStatus({ stale }: { stale: boolean }) {
  return stale ? (
    <span className="text-xs text-muted-foreground" role="status">
      Status stale
    </span>
  ) : null;
}

export const phaseLabels: Record<CardPhase, string> = {
  investigate: "Investigate",
  build: "Build",
  test: "Test",
  ship: "Ship",
  done: "Done",
};

const steps: CardPhase[] = ["investigate", "build", "test", "ship"];

interface PhaseLaneProps {
  phase: CardPhase;
  status: PresentationStatus;
  id?: string;
}

export function PhaseLane({ phase, status, id }: PhaseLaneProps) {
  if (phase === "done") return null;

  const current = steps.indexOf(phase);

  return (
    <span
      id={id}
      role="img"
      className="inline-flex min-w-0 shrink items-center gap-1.5 overflow-hidden text-xs text-muted-foreground"
      aria-label={`Phase: ${phaseLabels[phase]}, step ${current + 1} of ${steps.length}`}
      title={`Phase: ${phaseLabels[phase]}, step ${current + 1} of ${steps.length}`}
    >
      <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5">
        {steps.map((step, index) => (
          <span
            key={step}
            className={`h-1 w-2.5 rounded-full ${index <= current ? phaseFills[status] : "bg-border"}`}
          />
        ))}
      </span>
      <span aria-hidden="true" className="hidden truncate sm:inline">
        {phaseLabels[phase]}
      </span>
    </span>
  );
}

interface GlanceStatusMarkProps {
  kind: GlanceKind;
  step: GlanceStep | null;
  complete: boolean;
}

export function GlanceStatusMark({ kind, step }: GlanceStatusMarkProps) {
  switch (kind) {
    case "working":
    case "waiting":
      if (step === null) {
        return (
          <span data-glance-mark={kind} aria-hidden="true" className="inline-flex shrink-0">
            <StatusDot tone={kind === "working" ? "active" : "pending"} />
          </span>
        );
      }

      return (
        <span
          data-glance-mark={kind}
          aria-hidden="true"
          className="inline-flex shrink-0 items-center gap-[2px]"
        >
          {GLANCE_PHASES.map((phase, index) => (
            <span
              key={phase}
              className={`h-[3px] w-[5px] rounded-full ${
                index + 1 <= step
                  ? kind === "working"
                    ? "bg-timeline-accent"
                    : index + 1 === step
                      ? "bg-timeline-accent/45"
                      : "bg-timeline-accent/70"
                  : "bg-foreground/12"
              }`}
            />
          ))}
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

interface GlancePhaseMeterProps {
  step: GlanceStep;
  complete: boolean;
  kind: GlanceKind;
  id?: string;
  className?: string;
}

function phaseSegmentTone(
  segmentStep: number,
  step: GlanceStep,
  complete: boolean,
  kind: GlanceKind,
): string {
  if (complete) return "bg-muted-foreground";

  if (segmentStep < step) return "bg-timeline-accent";

  if (segmentStep > step) return "bg-foreground/10";

  switch (kind) {
    case "working":
      return "bg-timeline-accent/25";
    case "waiting":
      return "bg-timeline-accent/50";
    case "needs-you":
      return "bg-status-needs-you";
    case "blocked":
    case "failed":
      return "bg-destructive";
    case "ready-to-archive":
    case "done":
    case "idle":
      return "bg-timeline-accent";
  }
}

export function GlancePhaseMeter({
  step,
  complete,
  kind,
  id,
  className = "grid grid-cols-4 gap-1",
}: GlancePhaseMeterProps) {
  const activePhase = GLANCE_PHASES[step - 1] ?? "investigate";
  const label = complete ? "Done, 4 of 4" : `Phase: ${phaseLabels[activePhase]}, step ${step} of 4`;

  return (
    <span id={id} role="img" aria-label={label} title={label} className={className}>
      {GLANCE_PHASES.map((phase, index) => {
        const segmentStep = index + 1;
        const sweeping = !complete && segmentStep === step && kind === "working";

        return (
          <span
            key={phase}
            aria-hidden="true"
            className={`relative h-1 overflow-hidden rounded-full transition-colors duration-(--motion-duration-slow) ease-(--motion-ease-standard) motion-reduce:transition-none ${phaseSegmentTone(segmentStep, step, complete, kind)}`}
          >
            {sweeping ? (
              <span className="absolute inset-y-0 left-0 w-1/2 rounded-full bg-timeline-accent motion-safe:animate-[glance-sweep_calc(var(--motion-duration-slow)*4)_var(--motion-ease-smooth)_infinite] motion-reduce:w-full motion-reduce:animate-none" />
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

export const readyLabel = "Ready to archive";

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
  "not-ready": { text: "Not marked ready to archive yet", tone: "muted", icon: null },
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
