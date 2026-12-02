import { z } from "zod";
import type { EventKind } from "./domain";

export function classifyIdleEvent(
  events: Array<{ type: string; data: unknown; seq: number }>,
): Extract<EventKind, "completed" | "cancelled"> | null {
  const latestTerminal = [...events]
    .sort((left, right) => right.seq - left.seq)
    .find(
      (event) =>
        event.type === "turn/started" ||
        event.type === "turn/completed" ||
        event.type === "system/thread/interrupted",
    );

  if (latestTerminal?.type === "turn/completed") {
    return z.object({ status: z.literal("completed") }).safeParse(latestTerminal.data).success
      ? "completed"
      : null;
  }

  if (latestTerminal?.type === "system/thread/interrupted") {
    return z.object({ reason: z.literal("manual-stop") }).safeParse(latestTerminal.data).success
      ? "cancelled"
      : null;
  }

  return null;
}

export function classifyPendingInteraction(interaction: {
  status: string;
  payload: { kind: string };
}): Extract<EventKind, "question" | "approval"> | null {
  if (interaction.status !== "pending") return null;
  if (interaction.payload.kind === "user_question") return "question";
  if (interaction.payload.kind === "approval") return "approval";
  return null;
}
