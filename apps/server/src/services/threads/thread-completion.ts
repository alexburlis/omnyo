import { sql } from "drizzle-orm";
import {
  events,
  getPluginSettingsValues,
  pluginKv,
  threads,
  type DbConnection,
} from "@omnyo/db";
import { z } from "zod";

const reportText = z.string().trim().min(1).max(400);

const outcomeReceiptSchema = z.object({
  turnId: z.string().min(1),
  requestSeq: z.number().int().positive(),
  report: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("complete"),
      kind: z.enum(["action", "informational"]).optional(),
      outcome: reportText,
      evidence: reportText,
    }),
    z.object({
      status: z.literal("open"),
      blocker: reportText,
      next: reportText,
    }),
  ]),
});

type OutcomeReceipt = z.infer<typeof outcomeReceiptSchema>;

interface CompletionContext {
  threadId: string;
  requestSeq: number;
  completionSeq: number;
}

interface Continuation {
  threadId: string;
  title: string;
}

export function readWorkContinuations(
  db: DbConnection,
  sourceIds: readonly string[],
): Map<string, Continuation> {
  if (sourceIds.length === 0) return new Map();

  const rows = db.all<{
    sourceId: string;
    threadId: string;
    title: string;
  }>(sql`
    WITH candidates AS (
      SELECT
        source.id AS sourceId,
        continuation.id AS threadId,
        COALESCE(continuation.title, continuation.title_fallback, 'Untitled chat') AS title,
        ROW_NUMBER() OVER (
          PARTITION BY source.id ORDER BY continuation.created_at DESC, continuation.id DESC
        ) AS position
      FROM json_each(${JSON.stringify(sourceIds)}) AS requested
      JOIN ${threads} AS source ON source.id = requested.value
      JOIN ${threads} AS continuation ON continuation.source_thread_id = source.id
        AND continuation.project_id = source.project_id
        AND continuation.origin_kind = 'handoff'
        AND continuation.visibility = 'visible'
        AND continuation.deleted_at IS NULL
        AND continuation.created_at >= MAX(
          COALESCE(source.last_message_at, source.created_at), source.status_changed_at
        )
      WHERE source.status NOT IN ('active', 'starting', 'stopping')
    )
    SELECT sourceId, threadId, title FROM candidates WHERE position = 1
  `);

  return new Map(
    rows.map(({ sourceId, threadId, title }) => [
      sourceId,
      { threadId, title },
    ]),
  );
}

export const composerPredictionsId = "omnyo--composer-predictions";

const predictionReceiptSchema = z.object({
  provider: z.enum(["codex", "same-chat"]).default("codex"),
  sourceSeq: z.number().int().positive(),
  state: z.object({
    threadId: z.string(),
    basis: z.string(),
    status: z.literal("ready"),
    sameChat: z.literal(true).optional(),
    archiveReadiness: z.object({
      ready: z.literal(true),
      kind: z.literal("action"),
    }),
  }),
});

interface BoundEvidence {
  report?: OutcomeReceipt["report"];
  prediction?: { provider: "codex" | "same-chat"; basis: string };
}

function parseRecord(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function readBoundCompletionEvidence(
  db: DbConnection,
  inputs: readonly CompletionContext[],
) {
  const evidence = new Map<string, BoundEvidence>();

  if (inputs.length === 0) return { evidence, mode: null };
  const settings = getPluginSettingsValues(db, composerPredictionsId);

  const mode =
    settings.enabled !== undefined && settings.enabled !== "true"
      ? null
      : settings.provider === '"codex"'
        ? ("codex" as const)
        : settings.provider === undefined || settings.provider === '"same-chat"'
          ? ("same-chat" as const)
          : null;

  const rows = db.all<{
    threadId: string;
    requestSeq: number;
    completionSeq: number;
    turnId: string;
    isReport: number;
    value: string;
  }>(sql`
    SELECT outcome.thread_id AS threadId,
      json_extract(requested.value, '$.requestSeq') AS requestSeq,
      outcome.sequence AS completionSeq, outcome.turn_id AS turnId, receipt.value,
      (receipt.key = 'completion-report:v1:' || outcome.thread_id) AS isReport
    FROM json_each(${JSON.stringify(inputs)}) AS requested
    JOIN ${pluginKv} AS receipt ON receipt.plugin_id = ${composerPredictionsId}
      AND receipt.key IN (
        'completion-report:v1:' || json_extract(requested.value, '$.threadId'),
        'prediction:v1:' || json_extract(requested.value, '$.threadId')
      )
    JOIN ${events} AS outcome ON outcome.thread_id = json_extract(requested.value, '$.threadId')
      AND outcome.sequence = json_extract(requested.value, '$.completionSeq')
      AND outcome.type = 'turn/completed'
      AND outcome.scope_kind = 'turn'
      AND outcome.parent_tool_call_id IS NULL
      AND json_valid(outcome.data)
      AND json_extract(outcome.data, '$.status') = 'completed'
      AND json_extract(outcome.data, '$.parentToolCallId') IS NULL
  `);

  for (const row of rows) {
    if (row.requestSeq >= row.completionSeq) continue;
    const entry = evidence.get(row.threadId) ?? {};
    const record = parseRecord(row.value);

    if (row.isReport) {
      const receipt = outcomeReceiptSchema.safeParse(record).data;

      if (
        receipt &&
        receipt.turnId === row.turnId &&
        receipt.requestSeq === row.requestSeq
      )
        entry.report = receipt.report;
    } else {
      const prediction = predictionReceiptSchema.safeParse(record).data;

      if (
        prediction?.sourceSeq === row.completionSeq &&
        prediction.state.threadId === row.threadId &&
        (prediction.state.sameChat === true) ===
          (prediction.provider === "same-chat")
      )
        entry.prediction = {
          provider: prediction.provider,
          basis: prediction.state.basis,
        };
    }

    evidence.set(row.threadId, entry);
  }

  return { evidence, mode };
}
