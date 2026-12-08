import type {
  ThreadTimelineViewRow,
  TimelineViewTurnRow,
} from "@omnyo/thread-view";
import type { TimelineTurnActivity } from "@omnyo/server-contract";
import { isFoldedTurnRow, isQuickCleanTurn } from "./timeline-turn-activity";

/** Longer assistant text counts as an answer and ends a group of turns. */
const PROGRESS_NOTE_MAX_CHARS = 280;

/**
 * A one-line assistant note such as "Timer set; waiting for the build."
 * between two unattended turns. A longer or multi-line message, one with
 * attachments or git activity, or one still streaming is an answer instead.
 */
export function isProgressNote(row: ThreadTimelineViewRow): boolean {
  if (row.kind !== "conversation" || row.role !== "assistant") return false;

  const text = row.text.trim();

  return (
    row.status !== "streaming" &&
    row.attachments === null &&
    row.turnGit === null &&
    text.length > 0 &&
    text.length <= PROGRESS_NOTE_MAX_CHARS &&
    !text.includes("\n")
  );
}

function crossesCutoff(
  previous: TimelineViewTurnRow,
  next: TimelineViewTurnRow,
  cutoffAt: number | null,
): boolean {
  return (
    cutoffAt !== null &&
    previous.startedAt <= cutoffAt &&
    next.startedAt > cutoffAt
  );
}

function sumActivity(
  turns: readonly TimelineViewTurnRow[],
): TimelineTurnActivity | undefined {
  let total: TimelineTurnActivity | undefined;

  for (const turn of turns) {
    const activity = turn.activity;

    if (activity === undefined) continue;

    total =
      total === undefined
        ? { ...activity }
        : {
            commands: total.commands + activity.commands,
            files: total.files + activity.files,
            searches: total.searches + activity.searches,
            tools: total.tools + activity.tools,
            warnings: total.warnings + activity.warnings,
            failures: total.failures + activity.failures,
          };
  }

  return total;
}

const groupCache = new WeakMap<
  ThreadTimelineViewRow,
  { members: readonly ThreadTimelineViewRow[]; group: TimelineViewTurnRow }
>();

function sameMembers(
  left: readonly ThreadTimelineViewRow[],
  right: readonly ThreadTimelineViewRow[],
): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => row === right[index])
  );
}

function buildTurnGroup(
  members: ThreadTimelineViewRow[],
  turns: TimelineViewTurnRow[],
): TimelineViewTurnRow {
  const first = turns[0];
  const last = turns.at(-1);

  if (first === undefined || last === undefined) {
    throw new Error("A turn group needs at least one turn");
  }

  const cached = groupCache.get(first);

  if (cached !== undefined && sameMembers(cached.members, members)) {
    return cached.group;
  }

  const { absorbedRows: _lastAbsorbedRows, ...lastFields } = last;

  const group: TimelineViewTurnRow = {
    ...lastFields,
    id: `turn-group:${first.id}`,
    startedAt: first.startedAt,
    createdAt: first.createdAt,
    sourceSeqStart: Math.min(...members.map((row) => row.sourceSeqStart)),
    sourceSeqEnd: Math.max(...members.map((row) => row.sourceSeqEnd)),
    summaryCount: turns.reduce((sum, turn) => sum + turn.summaryCount, 0),
    activity: sumActivity(turns),
    children: members,
    turnGroup: { turnCount: turns.length },
  };

  groupCache.set(first, { members, group });

  return group;
}

/**
 * Folds finished turns that ran without a new user message, such as wakeups
 * from timers and background tasks, into one row. A group ends at the next
 * user message, at a substantive answer, at any other visible row and at the
 * unread cutoff, so new work since the reader last looked stays separate.
 * The message after the last turn of a group always stays visible.
 */
export function groupUnattendedTurns(
  rows: readonly ThreadTimelineViewRow[],
  cutoffAt: number | null,
): readonly ThreadTimelineViewRow[] {
  const grouped: ThreadTimelineViewRow[] = [];
  let changed = false;
  let index = 0;

  while (index < rows.length) {
    const row = rows[index];

    if (row === undefined) break;

    if (!isFoldedTurnRow(row)) {
      grouped.push(row);
      index += 1;
      continue;
    }

    const members: ThreadTimelineViewRow[] = [row];
    const turns: TimelineViewTurnRow[] = [row];
    let lastTurnIndex = index;

    for (;;) {
      let nextIndex = lastTurnIndex + 1;

      for (
        let candidate = rows[nextIndex];
        candidate !== undefined && isProgressNote(candidate);
        candidate = rows[nextIndex]
      ) {
        nextIndex += 1;
      }

      const next = rows[nextIndex];
      const previous = turns.at(-1);

      if (
        next === undefined ||
        previous === undefined ||
        !isFoldedTurnRow(next) ||
        crossesCutoff(previous, next, cutoffAt)
      ) {
        break;
      }

      members.push(...rows.slice(lastTurnIndex + 1, nextIndex), next);
      turns.push(next);
      lastTurnIndex = nextIndex;
    }

    if (turns.length === 1) {
      grouped.push(row);
    } else {
      grouped.push(buildTurnGroup(members, turns));
      changed = true;
    }

    index = lastTurnIndex + 1;
  }

  return changed ? grouped : rows;
}

export interface TurnGroupSections {
  /** Rows to show when quick steps are folded away. */
  notableRows: readonly ThreadTimelineViewRow[];
  /** Ids of the rows that only show once quick steps are revealed. */
  quickRowIds: ReadonlySet<string>;
  quickTurnCount: number;
}

/**
 * Splits a group's rows into notable turns (failed, stopped or a minute or
 * longer) and quick clean ones. Each progress note travels with the turn
 * before it.
 */
export function splitTurnGroupRows(
  rows: readonly ThreadTimelineViewRow[],
): TurnGroupSections {
  const notableRows: ThreadTimelineViewRow[] = [];
  const quickRowIds = new Set<string>();
  let quickTurnCount = 0;
  let currentIsQuick = false;

  for (const row of rows) {
    if (isFoldedTurnRow(row)) {
      currentIsQuick = isQuickCleanTurn(row);

      if (currentIsQuick) quickTurnCount += 1;
    }

    if (currentIsQuick) {
      quickRowIds.add(row.id);
    } else {
      notableRows.push(row);
    }
  }

  return { notableRows, quickRowIds, quickTurnCount };
}
