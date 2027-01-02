import {
  analyzeWorkFailureRecovery,
  isHumanThreadInput,
  parseAgentMessageEnvelope,
  type ThreadTimelineViewRow as Row,
  type TimelineViewTurnRow,
  type WorkFailureStep,
} from "@omnyo/thread-view";
import {
  isFailedTimelineWork,
  timelineRowToWorkFailureSteps,
} from "./timeline-work-summary-note";
import type { InterruptionHistory } from "./timeline-turn-activity";

type Message = Extract<Row, { kind: "conversation" }>;

type Assistant = Extract<Message, { role: "assistant" }>;

export interface ActivityRow extends TimelineViewTurnRow {
  minimalistActivity: true;
  progress: Assistant | null;
  children: Row[];
}

export function isActivityRow(row: Row): row is ActivityRow {
  return row.kind === "turn" && "minimalistActivity" in row;
}

function routineMessage(row: Message): boolean {
  if (
    row.attachments ||
    /[?？]|\]\(|\x60\x60\x60|https?:\/\/|::[a-z]+[{-]/iu.test(row.text)
  )
    return false;

  if (row.role === "assistant") {
    return (
      row.phase === "commentary" && row.status !== "streaming" && !row.turnGit
    );
  }

  if (row.turnRequest.status !== "accepted" || isHumanThreadInput(row))
    return false;

  switch (row.systemMessageKind) {
    case "child-completed":
    case "tool-result-delivered":
      return true;
    case "child-outcome-batch": {
      const subject = row.systemMessageSubject;

      return (
        subject?.kind === "thread-batch" &&
        subject.count > 0 &&
        subject.outcomes?.length === subject.count &&
        subject.outcomes.every((item) => item.status === "completed")
      );
    }

    case "unlabeled":
      return (
        row.maintenance === "auto-compaction" ||
        row.initiator === "agent" ||
        row.senderThreadId !== null ||
        parseAgentMessageEnvelope(row.text) !== null
      );
    default:
      return false;
  }
}

export function startupActivity(row: Row) {
  if (
    row.kind !== "system" ||
    row.systemKind !== "operation" ||
    row.status !== "completed"
  )
    return null;

  if (row.operationKind === "thread-provisioning") return "setup";

  if (
    row.operationKind === "warning" &&
    row.title.startsWith("Under-development features enabled:")
  )
    return "features";

  return null;
}

function routine(row: Row): boolean {
  switch (row.kind) {
    case "conversation":
      return routineMessage(row);
    case "turn":
      return row.status === "completed";
    case "system":
      if (row.systemKind !== "operation") return false;

      if (row.operationKind === "reasoning")
        return row.status !== "error" && row.status !== "interrupted";

      if (row.status !== "completed") return false;

      return (
        startupActivity(row) !== null ||
        row.operationKind === "compaction" ||
        (row.operationKind === "generic" &&
          row.activityRef?.kind === "child" &&
          row.activityRef.state === "finished")
      );
    case "work":
      return (
        row.status !== "interrupted" &&
        row.workKind !== "approval" &&
        row.workKind !== "question" &&
        row.workKind !== "form" &&
        row.workKind !== "image-generation" &&
        !(row.workKind === "workflow" && row.status === "pending") &&
        !(
          "approvalStatus" in row &&
          (row.approvalStatus === "waiting_for_approval" ||
            row.approvalStatus === "denied")
        )
      );
    case "step-summary":
    case "bundle-summary":
      return row.children.every(routine);
  }
}

// INVARIANT: Work summaries can contain approval requests. Restore their original order before deciding visibility.
function unpack(rows: readonly Row[], cutoff: number | null): Row[] {
  const result: Row[] = [];

  for (const row of rows) {
    if (row.kind === "bundle-summary" || row.kind === "step-summary") {
      for (const child of row.children) result.push(child);
    } else if (
      row.kind === "turn" &&
      row.children?.length &&
      (row.status === "pending" ||
        (row.status === "completed" &&
          (row.children.some((child) => !routine(child)) ||
            (cutoff !== null &&
              row.startedAt <= cutoff &&
              row.children.some((child) => child.startedAt > cutoff)) ||
            analyzeWorkFailureRecovery(
              timelineRowToWorkFailureSteps(row.children),
            ).unrecoveredCount > 0)))
    ) {
      for (const child of unpack(row.children, cutoff)) result.push(child);
    } else result.push(row);
  }

  return result;
}

function unresolvedRows(rows: Row[]) {
  const unresolved = new Set<Row>();

  if (!rows.some(isFailedTimelineWork)) return unresolved;

  const sources = new Map<WorkFailureStep, Row>();

  const steps = rows.flatMap((row) => {
    const rowSteps = timelineRowToWorkFailureSteps([row]);

    if (isFailedTimelineWork(row)) {
      if (!rowSteps.length) unresolved.add(row);

      for (const step of rowSteps) sources.set(step, row);
    }

    return rowSteps;
  });

  analyzeWorkFailureRecovery(steps, (step) => {
    const row = sources.get(step);

    if (row) unresolved.add(row);
  });

  return unresolved;
}

export function minimalistActivityRows(
  rows: readonly Row[],
  active: boolean,
  cutoff: number | null,
  showIdle = false,
  interruptions?: InterruptionHistory,
): Row[] {
  const output: Row[] = [];
  let section: Row[] = [];
  let anchor: Row | undefined;
  let sectionKey: string | undefined;

  function flush(live: boolean) {
    const first = section[0] ?? anchor;

    if (!first) return;
    const history: Row[] = [];
    const visible: Row[] = [];
    let progress: Assistant | null = null;
    const unresolved = unresolvedRows(section);

    for (const row of section) {
      if (interruptions?.has(row.id)) {
        progress = null;
        history.push(row);
        continue;
      }

      if (!routine(row) || unresolved.has(row)) {
        visible.push(row);
        continue;
      }

      if (row.kind === "conversation" && row.role === "assistant")
        progress = row;
      history.push(row);
    }

    const last = history.at(-1);
    const start = history[0] ?? first;

    if (last || (live && showIdle)) {
      const turnId = start.turnId ?? anchor?.turnId ?? start.id;

      const activity: ActivityRow = {
        kind: "turn",
        minimalistActivity: true,
        children: history,
        id: "activity:" + (sectionKey ?? first.id),
        progress: live ? progress : null,
        threadId: first.threadId,
        turnId,
        startedAt: start.startedAt,
        createdAt: start.createdAt,
        completedAt: live
          ? null
          : last?.kind === "turn"
            ? last.completedAt
            : (last?.createdAt ?? null),
        sourceSeqStart: start.sourceSeqStart,
        sourceSeqEnd: last?.sourceSeqEnd ?? start.sourceSeqEnd,
        summaryCount: history.reduce(
          (count, row) => count + (row.kind === "turn" ? row.summaryCount : 1),
          0,
        ),
        status: live ? "pending" : "completed",
      };

      output.push(activity);
    }

    for (const row of visible) output.push(row);
    section = [];
  }

  let awaitingSteerReply = false;

  for (const row of unpack(rows, cutoff)) {
    const previous = section.at(-1) ?? anchor;

    if (
      cutoff !== null &&
      previous &&
      previous.startedAt <= cutoff &&
      row.startedAt > cutoff
    ) {
      flush(false);
      sectionKey = "unread:" + row.id;
    }

    if (interruptions?.has(row.id)) {
      section.push(row);
      continue;
    }

    let message = false;

    if (row.kind === "conversation") {
      message = !routineMessage(row);

      if (row.role === "user" && isHumanThreadInput(row)) {
        awaitingSteerReply =
          row.turnRequest.kind === "steer" &&
          row.turnRequest.status === "accepted";
      } else if (row.role === "assistant") {
        message ||= awaitingSteerReply;
        awaitingSteerReply = false;
      }
    }

    if (
      message ||
      (row.kind === "turn" && row.status !== "completed") ||
      (row.kind === "system" &&
        row.systemKind === "operation" &&
        row.operationKind === "thread-interrupted")
    ) {
      flush(false);
      output.push(row);
      anchor = row;
      sectionKey = row.id;
      continue;
    }

    section.push(row);
  }

  const last = section.at(-1) ?? anchor;

  const live =
    active &&
    (last?.kind !== "turn" || last.status === "pending") &&
    !(
      last?.kind === "conversation" &&
      last.role === "assistant" &&
      (last.status === "streaming" || last.phase === "final_answer")
    );

  flush(live);

  return output;
}
