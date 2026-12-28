import { sql } from "drizzle-orm";
import { type DbConnection } from "@omnyo/db";
import {
  threadEventPlanStepsItemSchema,
  type InboxRunningProgress,
} from "@omnyo/domain";
import { sliceUtf16Head } from "@omnyo/domain/text-utils";
import { z } from "zod";
import { runEventLoopWorkSync } from "../system/event-loop-work.js";

const NOTE_MAX_LENGTH = 200;

const agentMessageDataSchema = z.object({
  item: z.object({ type: z.literal("agentMessage"), text: z.string() }),
});

const commandDataSchema = z.object({
  item: z.object({
    type: z.literal("commandExecution"),
    presentation: z.object({ title: z.string().optional() }).optional(),
  }),
});

const planStepsDataSchema = z.object({ item: threadEventPlanStepsItemSchema });

export interface TurnProgress {
  note: string | null;
  progress: InboxRunningProgress | null;
}

export function progressNote(text: string): string | null {
  const line = text
    .split("\n")
    .map((part) =>
      part
        .replace(/^\s*(#+|[-*>]|\d+\.)\s+/, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .find((part) => part.length > 0);

  if (line === undefined) return null;

  return line.length <= NOTE_MAX_LENGTH
    ? line
    : `${sliceUtf16Head(line, NOTE_MAX_LENGTH - 1).trimEnd()}…`;
}

function parsed<T>(schema: z.ZodType<T>, data: string | undefined): T | null {
  if (data === undefined) return null;
  const result = schema.safeParse(JSON.parse(data));

  return result.success ? result.data : null;
}

export type TurnProgressQueryKind =
  | "turnStarted"
  | "agentMessage"
  | "commandExecution"
  | "planSteps";

export function buildTurnProgressQuery(
  kind: TurnProgressQueryKind,
  threadId: string,
  after: number,
) {
  switch (kind) {
    case "turnStarted":
      return sql`
        SELECT sequence
        FROM events INDEXED BY events_thread_type_sequence_idx
        WHERE thread_id = ${threadId}
          AND type = 'turn/started'
        ORDER BY sequence DESC
        LIMIT 1
      `;
    case "agentMessage":
      return sql`
        SELECT data, sequence
        FROM events INDEXED BY events_thread_type_item_kind_sequence_idx
        WHERE thread_id = ${threadId}
          AND item_kind = 'agentMessage'
          AND type = 'item/completed'
          AND item_kind IN ('agentMessage', 'plan', 'backgroundTask', 'delegation', 'toolCall')
          AND type IN ('item/started', 'item/completed', 'item/backgroundTask/progress', 'item/backgroundTask/completed', 'item/delegation/progress', 'item/delegation/completed')
          AND sequence > ${after}
        ORDER BY sequence DESC
        LIMIT 1
      `;
    case "commandExecution":
      return sql`
        SELECT data, sequence
        FROM events INDEXED BY events_thread_type_sequence_idx
        WHERE thread_id = ${threadId}
          AND type = 'item/started'
          AND item_kind = 'commandExecution'
          AND sequence > ${after}
        ORDER BY sequence DESC
        LIMIT 1
      `;
    case "planSteps":
      return sql`
        SELECT data, sequence
        FROM events INDEXED BY events_plan_steps_thread_sequence_idx
        WHERE thread_id = ${threadId}
          AND ((item_kind = 'planSteps' AND type = 'item/completed') OR type = 'turn/plan/updated')
          AND item_kind = 'planSteps'
          AND type = 'item/completed'
          AND sequence > ${after}
        ORDER BY sequence DESC
        LIMIT 1
      `;
  }
}

function latestData(
  db: DbConnection,
  threadId: string,
  kind: Exclude<TurnProgressQueryKind, "turnStarted">,
  after: number,
): { data: string; sequence: number } | undefined {
  return db.get<{ data: string; sequence: number }>(
    buildTurnProgressQuery(kind, threadId, after),
  );
}

export function readTurnProgress(
  db: DbConnection,
  threadId: string,
): TurnProgress {
  return runEventLoopWorkSync("inbox:turn-progress", () => {
    const turnStart =
      db.get<{ sequence: number }>(
        buildTurnProgressQuery("turnStarted", threadId, -1),
      )?.sequence ?? -1;

    const message = parsed(
      agentMessageDataSchema,
      latestData(db, threadId, "agentMessage", turnStart)?.data,
    );

    const command = parsed(
      commandDataSchema,
      latestData(db, threadId, "commandExecution", turnStart)?.data,
    );

    const commandTitle = command?.item.presentation?.title?.trim() ?? "";

    const note =
      (message === null ? null : progressNote(message.item.text)) ??
      (commandTitle.length === 0
        ? null
        : progressNote(`Running ${commandTitle}`));

    const planRow = latestData(db, threadId, "planSteps", -1);

    const plan = parsed(planStepsDataSchema, planRow?.data);
    const steps = plan?.item.steps ?? [];

    const done = steps.filter(
      (step) => step.status === "completed" || step.status === "failed",
    ).length;

    const current =
      planRow !== undefined &&
      steps.length > 0 &&
      (planRow.sequence > turnStart || done < steps.length);

    return {
      note,
      progress: current ? { done, total: steps.length } : null,
    };
  });
}
