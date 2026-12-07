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

function firstTrimmedLine(value: unknown): string {
  if (typeof value !== "string") return "";

  for (const line of value.split(/\r?\n/u)) {
    const trimmed = line.trim();

    if (trimmed.length > 0) return trimmed;
  }

  return "";
}

export function interactionPromptSignature(
  kind: Extract<EventKind, "question" | "approval">,
  interaction: { payload: unknown },
): string {
  const payload =
    typeof interaction.payload === "object" && interaction.payload !== null
      ? (interaction.payload as Record<string, unknown>)
      : null;

  if (!payload) return `${kind}\0`;

  if (payload.kind === "user_question" && Array.isArray(payload.questions)) {
    const firstQuestion = payload.questions[0] as
      | Record<string, unknown>
      | undefined;

    return `${kind}\0${firstTrimmedLine(firstQuestion?.prompt)}`;
  }

  if (
    payload.kind === "approval" &&
    typeof payload.subject === "object" &&
    payload.subject !== null
  ) {
    const subject = payload.subject as Record<string, unknown>;

    if (subject.kind === "command") {
      return `${kind}\0command\0${firstTrimmedLine(subject.command)}`;
    }

    if (subject.kind === "permission_grant") {
      return `${kind}\0permission_grant\0${typeof subject.toolName === "string" ? subject.toolName : ""}`;
    }

    if (subject.kind === "tool_use") {
      const presentation =
        typeof subject.presentation === "object" && subject.presentation !== null
          ? (subject.presentation as Record<string, unknown>)
          : null;
      const label =
        presentation &&
        typeof presentation.label === "object" &&
        presentation.label !== null
          ? (presentation.label as Record<string, unknown>).pending
          : undefined;

      return `${kind}\0tool_use\0${firstTrimmedLine(label) || (typeof subject.tool === "string" ? subject.tool : "")}`;
    }

    return `${kind}\0${typeof subject.kind === "string" ? subject.kind : ""}\0${firstTrimmedLine(payload.reason)}`;
  }

  if ("title" in payload) {
    return `${kind}\0${firstTrimmedLine(payload.title)}`;
  }

  return `${kind}\0`;
}
