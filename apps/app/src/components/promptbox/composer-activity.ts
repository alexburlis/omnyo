import type { ActiveThinking, ThreadTimelinePendingTodos } from "@omnyo/domain";
import { summarizeLiveActivity } from "@/components/thread/timeline/live-activity";
import type { TimelineRow } from "@omnyo/server-contract";

export type ComposerWorkingState = "timeline" | ComposerActivity;

export interface ComposerActivity {
  label: string;
  detail: string;
  kind: "generic" | "detail";
  startedAt: number | null;
  pendingTodos?: ThreadTimelinePendingTodos | null;
  thinkingDetails?: string | null;
  isThinking?: boolean;
  reasoningId?: string | null;
}

export function activeTurnStartedAt(
  rows: readonly TimelineRow[],
): number | null {
  const last = rows.at(-1);

  if (last === undefined) return null;

  if (last.turnId === null) {
    return last.kind === "conversation" ? last.startedAt : null;
  }

  if (last.kind === "turn" && last.completedAt !== null) return null;
  let startedAt = last.startedAt;

  for (let index = rows.length - 2; index >= 0; index -= 1) {
    const row = rows[index];

    if (row === undefined || row.turnId !== last.turnId) break;
    startedAt = Math.min(startedAt, row.startedAt);
  }

  return startedAt;
}

export function resolveComposerWorkingState({
  activeThinking,
  rows,
  pendingTodos,
}: {
  activeThinking: ActiveThinking | null;
  rows: readonly TimelineRow[];
  pendingTodos: ThreadTimelinePendingTodos | null;
}): ComposerWorkingState {
  const activity = summarizeLiveActivity({
    activeThinking,
    rows,
    label: undefined,
  });

  const hasTodoSteps = (pendingTodos?.items.length ?? 0) > 0;

  const thinkingDetails = activeThinking?.text.trim()
    ? activeThinking.text
    : null;

  const label =
    activity.label ??
    (activity.isThinking || thinkingDetails !== null ? "Thinking" : "Working");

  return {
    label,
    detail: activity.detail ?? label,
    kind:
      activity.label !== undefined || hasTodoSteps || thinkingDetails !== null
        ? "detail"
        : "generic",
    startedAt: activity.startedAt ?? activeTurnStartedAt(rows),
    pendingTodos: hasTodoSteps ? pendingTodos : null,
    thinkingDetails,
    isThinking: activity.isThinking || thinkingDetails !== null,
    reasoningId: activeThinking?.id ?? null,
  };
}
