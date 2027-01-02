import type { TimelineRow } from "@omnyo/server-contract";
import {
  APP_UPDATE_INTERRUPTION_TITLE,
  analyzeWorkFailureRecovery,
  type ThreadTimelineViewRow,
  type TimelineViewTurnRow,
} from "@omnyo/thread-view";
import { timelineRowToWorkFailureSteps } from "./timeline-work-summary-note";

type TimelineViewSourceSystemRow = Extract<
  ThreadTimelineViewRow,
  { kind: "system" }
>;

/**
 * How a finished turn, or a group of unattended turns, ended:
 * `recovered` means a step failed but the work carried on to a normal end.
 */
export type TurnOutcome = "clean" | "recovered" | "failed" | "stopped";

export interface TurnActivityLine {
  duration: string | null;
  diffStats: { added: number; removed: number } | null;
  warningCount: number;
  failureCount: number;
  outcome: TurnOutcome;
}

const SECOND_MS = 1_000;

const MINUTE_MS = 60 * SECOND_MS;

const HOUR_MS = 60 * MINUTE_MS;

const DETAILED_DURATION_LIMIT_MS = 10 * MINUTE_MS;

/** Finished turns shorter than this, with no failures, fold behind "Show quick steps". */
export const QUICK_TURN_LIMIT_MS = MINUTE_MS;

export function formatWorkedDuration(durationMs: number): string {
  if (durationMs < MINUTE_MS) {
    return `${Math.max(1, Math.round(durationMs / SECOND_MS))}s`;
  }

  if (durationMs < DETAILED_DURATION_LIMIT_MS) {
    const totalSeconds = Math.round(durationMs / SECOND_MS);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;

    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }

  if (durationMs < HOUR_MS) {
    return `${Math.floor(durationMs / MINUTE_MS)}m`;
  }

  const hours = Math.floor(durationMs / HOUR_MS);
  const minutes = Math.floor((durationMs % HOUR_MS) / MINUTE_MS);

  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

function addDiffStats(
  rows: readonly ThreadTimelineViewRow[],
  total: { added: number; removed: number; files: number },
): void {
  for (const row of rows) {
    if (row.kind === "work" && row.workKind === "file-change") {
      total.added += row.change.diffStats.added;
      total.removed += row.change.diffStats.removed;
      total.files += 1;
    } else if (row.kind === "bundle-summary" || row.kind === "step-summary") {
      addDiffStats(row.children, total);
    } else if (row.kind === "turn" && row.children !== null) {
      addDiffStats(row.children, total);
    }
  }
}

function turnDiffStats(
  row: TimelineViewTurnRow,
): { added: number; removed: number } | null {
  if (row.children === null) return null;
  const total = { added: 0, removed: 0, files: 0 };
  addDiffStats(row.children, total);

  if (total.files === 0 || total.added + total.removed === 0) return null;

  return { added: total.added, removed: total.removed };
}

export function isFoldedTurnRow(
  row: ThreadTimelineViewRow,
): row is TimelineViewTurnRow {
  return row.kind === "turn" && row.status !== "pending";
}

/** A failed turn can flush partial assistant text as completed. Exclude the
 * whole attempt before looking for a subsequent answer in this chat. */
export function latestSuccessfulReply(
  rows: readonly TimelineRow[],
  scopeActive: boolean,
) {
  const threadId = rows[0]?.threadId;
  const unsuccessful = new Set<string>();

  for (const row of rows) {
    if (row.threadId !== threadId || row.turnId === null) continue;

    if (
      (row.kind === "turn" && row.status !== "completed") ||
      (row.kind === "system" &&
        (row.systemKind === "error" ||
          (row.systemKind === "operation" &&
            row.operationKind === "thread-interrupted")))
    ) {
      unsuccessful.add(row.turnId);
    }
  }

  const activeTurnId = scopeActive ? rows.at(-1)?.turnId : undefined;

  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;

    if (
      row.threadId === threadId &&
      row.kind === "conversation" &&
      row.role === "assistant" &&
      row.status !== "streaming" &&
      row.phase !== "commentary" &&
      (row.turnId !== activeTurnId ||
        (row.phase === "final_answer" && row.status === "completed")) &&
      (row.turnId === null || !unsuccessful.has(row.turnId)) &&
      row.text.trim().length > 0
    )
      return row;
  }

  return undefined;
}

export function turnGroupMembers(
  row: TimelineViewTurnRow,
): readonly TimelineViewTurnRow[] {
  if (row.turnGroup === undefined || row.children === null) return [row];

  return row.children.filter(isFoldedTurnRow);
}

function turnWorkedMs(row: TimelineViewTurnRow): number | null {
  return row.completedAt === null ? null : row.completedAt - row.startedAt;
}

function turnOutcome(
  last: TimelineViewTurnRow,
  failureCount: number,
): TurnOutcome {
  if (last.status === "error") return "failed";

  if (last.status === "interrupted") return "stopped";

  return failureCount > 0 ? "recovered" : "clean";
}

export function isQuickCleanTurn(row: TimelineViewTurnRow): boolean {
  const workedMs = turnWorkedMs(row);

  return (
    row.status === "completed" &&
    (row.activity?.failures ?? 0) === 0 &&
    workedMs !== null &&
    workedMs < QUICK_TURN_LIMIT_MS
  );
}

export function buildTurnActivityLine(
  row: TimelineViewTurnRow,
): TurnActivityLine {
  const members = turnGroupMembers(row);
  const last = members.at(-1) ?? row;
  let workedMs: number | null = 0;
  let warningCount = 0;
  let failureCount = 0;

  for (const member of members) {
    const memberMs = turnWorkedMs(member);
    workedMs =
      workedMs === null || memberMs === null ? null : workedMs + memberMs;
    warningCount +=
      (member.activity?.warnings ?? 0) + (member.absorbedRows?.length ?? 0);
    failureCount +=
      member.children !== null && member.children.length > 0
        ? analyzeWorkFailureRecovery(
            timelineRowToWorkFailureSteps(member.children),
          ).unrecoveredCount
        : (member.activity?.failures ?? 0);

    for (const child of member.children ?? []) {
      if (child.kind !== "turn") continue;
      warningCount += child.activity?.warnings ?? 0;

      if (!child.children?.length)
        failureCount += child.activity?.failures ?? 0;
    }

    if (member !== last && member.status === "error") failureCount += 1;
  }

  return {
    duration: workedMs === null ? null : formatWorkedDuration(workedMs),
    diffStats: turnDiffStats(row),
    warningCount,
    failureCount,
    outcome: turnOutcome(last, failureCount),
  };
}

function isWarningRow(
  row: ThreadTimelineViewRow,
): row is TimelineViewSourceSystemRow {
  return (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    (row.operationKind === "warning" || row.operationKind === "deprecation")
  );
}

function findFoldedTurnHolding(
  foldedTurns: readonly TimelineViewTurnRow[],
  warning: TimelineViewSourceSystemRow,
): TimelineViewTurnRow | null {
  const latest = foldedTurns.at(-1);

  if (latest === undefined) return null;

  const segments = foldedTurns.filter((turn) => turn.turnId === latest.turnId);
  const seq = warning.sourceSeqStart;

  const isInsideTurn =
    seq >= Math.min(...segments.map((turn) => turn.sourceSeqStart)) &&
    seq <= Math.max(...segments.map((turn) => turn.sourceSeqEnd));

  if (!isInsideTurn) return null;

  return segments.filter((turn) => turn.sourceSeqStart <= seq).at(-1) ?? null;
}

function findFollowingFoldedTurn(
  rows: readonly ThreadTimelineViewRow[],
  warningIndex: number,
): TimelineViewTurnRow | null {
  for (let index = warningIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];

    if (row === undefined) return null;

    if (isFoldedTurnRow(row)) return row;

    const isSkippable =
      (row.kind === "system" && !isUpdatePauseRow(row)) ||
      (row.kind === "conversation" && row.role === "user");

    if (!isSkippable) return null;
  }

  return null;
}

export function foldWarningsIntoFinishedTurns(
  rows: readonly ThreadTimelineViewRow[],
): readonly ThreadTimelineViewRow[] {
  const absorbedByTurnId = new Map<string, TimelineViewSourceSystemRow[]>();

  const kept: ThreadTimelineViewRow[] = [];
  const foldedTurns: TimelineViewTurnRow[] = [];

  for (const [index, row] of rows.entries()) {
    if (isFoldedTurnRow(row)) {
      foldedTurns.push(row);
      kept.push(row);
      continue;
    }

    if (!isWarningRow(row)) {
      kept.push(row);
      continue;
    }

    const target =
      findFoldedTurnHolding(foldedTurns, row) ??
      findFollowingFoldedTurn(rows, index);

    if (target === null) {
      kept.push(row);
      continue;
    }

    const absorbed = absorbedByTurnId.get(target.id) ?? [];
    absorbed.push(row);
    absorbedByTurnId.set(target.id, absorbed);
  }

  if (absorbedByTurnId.size === 0) return rows;

  return kept.map((row) => {
    if (row.kind !== "turn") return row;

    const absorbedRows = absorbedByTurnId.get(row.id);

    return absorbedRows === undefined ? row : { ...row, absorbedRows };
  });
}

export function isUpdatePauseRow(row: ThreadTimelineViewRow): boolean {
  return (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "thread-interrupted" &&
    row.title === APP_UPDATE_INTERRUPTION_TITLE
  );
}

export const legacyRetryDetail = "Please retry the thread to continue.";

export function isRetryableInterruption(row: ThreadTimelineViewRow): boolean {
  if (row.kind !== "system") return false;

  if (row.systemKind === "error") {
    return (
      row.errorCode === "host_daemon_restarted" ||
      row.errorCode === "host_connection_lost" ||
      row.errorCode === "provider_turn_idle" ||
      row.errorCode === "app_update" ||
      (row.errorCode === "thread_command_failed" &&
        row.detail === legacyRetryDetail)
    );
  }

  return isUpdatePauseRow(row) || row.systemKind === "reconnect";
}

type InterruptionState = "resumed" | "reconnecting";

export type InterruptionHistory = ReadonlyMap<string, InterruptionState>;

/** A later attempt can be running long before its final answer. */
export function interruptionHistory(
  rows: readonly TimelineRow[],
  running: boolean,
): InterruptionHistory {
  const history = new Map<string, InterruptionState>();
  const interrupted = new Map<string, InterruptionState>();
  const threadId = rows[0]?.threadId;
  let later: TimelineRow | undefined;

  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;

    if (row.threadId !== threadId) continue;

    if (isRetryableInterruption(row)) {
      const resumed =
        later &&
        later.sourceSeqStart > row.sourceSeqEnd &&
        (later.turnId !== row.turnId ||
          (row.kind === "system" && row.systemKind === "reconnect"));

      // INVARIANT: Runtime can advance before the timeline confirms recovery.
      if (!resumed && (!running || later)) continue;
      const state = resumed ? "resumed" : "reconnecting";
      history.set(row.id, state);

      // INVARIANT: Thread-scoped update markers have no turn id.
      const prior = rows[index - 1];

      const id =
        row.turnId ??
        (prior?.kind === "turn" &&
        prior.threadId === threadId &&
        prior.status === "interrupted"
          ? prior.turnId
          : null);

      if (id !== null) interrupted.set(id, state);
    }

    if (row.turnId === null) continue;

    const state = interrupted.get(row.turnId);

    if (
      state &&
      ((row.kind === "turn" &&
        (row.status === "interrupted" || row.status === "error")) ||
        (row.kind === "work" && row.status === "interrupted"))
    )
      history.set(row.id, state);

    if (
      !later &&
      (row.kind === "turn" ||
        row.kind === "work" ||
        (row.kind === "conversation" &&
          (row.role === "assistant" || row.turnRequest.status === "accepted")))
    )
      later = row;
  }

  return history;
}

export function findUpdatePauseResumedAt(
  rows: readonly ThreadTimelineViewRow[],
  afterIndex: number,
): number | null {
  for (let index = afterIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];

    if (row !== undefined && row.kind !== "system") return row.startedAt;
  }

  return null;
}

export function formatUpdatePauseLabel(resumedAt: number | null): string {
  if (resumedAt === null) return "Paused for an Omnyo update";

  const time = new Date(resumedAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  return `Paused for an Omnyo update · resumed ${time}`;
}
