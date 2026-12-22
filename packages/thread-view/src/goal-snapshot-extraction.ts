import {
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  CLAUDE_GOAL_EXTENSION_KIND,
  claudeGoalPayloadSchema,
  codexGoalPayloadSchema,
} from "@omnyo/domain";
import type { ThreadEvent, ThreadTimelineGoal } from "@omnyo/domain";
import type { ThreadEventWithMeta } from "./build-event-projection.js";
import { getOrderedThreadEvents } from "./group-event-projection-turns.js";

type GoalSnapshotCandidate =
  | {
      kind: "updated";
      goal: ThreadTimelineGoal;
      seq: number;
    }
  | {
      kind: "cleared";
      seq: number;
    };

function extractGoalSnapshotCandidate(
  event: ThreadEvent,
  meta: { createdAt: number; seq: number },
): GoalSnapshotCandidate | null {
  if (event.type !== "thread/extensionState/updated") return null;

  const schema =
    event.kind === LEGACY_CODEX_GOAL_EXTENSION_KIND
      ? codexGoalPayloadSchema
      : event.kind === CLAUDE_GOAL_EXTENSION_KIND
        ? claudeGoalPayloadSchema
        : null;

  if (!schema) return null;

  if (event.payload === null) return { kind: "cleared", seq: meta.seq };

  const payload = schema.safeParse(event.payload);

  if (!payload.success) {
    return null;
  }

  return {
    kind: "updated",
    seq: meta.seq,
    goal: {
      sourceSeq: meta.seq,
      updatedAt: meta.createdAt,
      ...payload.data,
    },
  };
}

export function extractThreadTimelineGoal(
  events: readonly ThreadEventWithMeta[],
): ThreadTimelineGoal | null {
  let best: GoalSnapshotCandidate | null = null;

  for (const { event, meta } of getOrderedThreadEvents(events)) {
    const candidate = extractGoalSnapshotCandidate(event, meta);

    if (!candidate) continue;

    if (best === null || candidate.seq > best.seq) {
      best = candidate;
    }
  }

  if (best === null || best.kind === "cleared") return null;

  return best.goal;
}
