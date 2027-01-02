import { sql } from "drizzle-orm";
import {
  events,
  getPluginSettingsValues,
  pluginKv,
  threads,
  type DbConnection,
} from "@omnyo/db";
import {
  archiveCommitmentsSchema,
  type ThreadWorkAssessment,
} from "@omnyo/domain";
import { z } from "zod";

const reportText = z.string().trim().min(1).max(400);

const objectiveSchema = z.object({
  commitments: archiveCommitmentsSchema.optional(),
  goal: z.string().trim().min(1).max(160),
  status: z.enum(["fulfilled", "ongoing", "uncertain"]),
});

const outcomeReceiptSchema = z.object({
  turnId: z.string().min(1),
  requestSeq: z.number().int().positive(),
  report: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("complete"),
      kind: z.enum(["action", "informational"]).optional(),
      outcome: reportText,
      evidence: reportText,
      objective: objectiveSchema.optional(),
      keepOpenReason: reportText.optional(),
    }),
    z.object({
      status: z.literal("open"),
      owner: z.enum(["user", "agent", "external", "unknown"]).optional(),
      blocker: reportText,
      next: reportText,
    }),
    z.object({ status: z.literal("unassessed"), reason: reportText }),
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
    status: z.enum(["ready", "none"]),
    sameChat: z.literal(true).optional(),
    archiveReadiness: z.object({
      ready: z.literal(true),
      objective: objectiveSchema,
      reason: reportText,
      kind: z.enum(["action", "informational"]),
      ask: z.null().optional(),
      waitingOn: z.null().optional(),
      owner: z.never().optional(),
    }),
  }),
});

interface BoundEvidence {
  completedAt: number;
  report?: OutcomeReceipt["report"];
  prediction?: {
    provider: "codex" | "same-chat";
    basis: string;
    kind: "action" | "informational";
    objective: z.infer<typeof objectiveSchema>;
  };
}

export function confirmArchiveAssessment(
  assessment: ThreadWorkAssessment,
  bound: BoundEvidence | undefined,
  mode: "codex" | "same-chat" | null,
  continued: boolean,
  pendingObjective?: string,
  commitments?: ReturnType<typeof archiveCommitmentsSchema.parse>,
  changed = false,
): ThreadWorkAssessment {
  const report = bound?.report;
  const withheld = { ...assessment, archiveReady: false, recap: null };

  if (continued)
    return { ...withheld, reason: "Work continued in another chat." };

  if (report?.status === "open")
    return {
      ...withheld,
      reason: report.blocker,
      outcome: { kind: "open", owner: report.owner ?? "unknown" },
    };

  if (report?.status === "unassessed")
    return {
      ...withheld,
      reason: report.reason,
      outcome: { kind: "unassessed" },
    };

  if (report?.keepOpenReason)
    return {
      ...withheld,
      reason: report.keepOpenReason,
      recap: report.outcome,
    };

  if (
    assessment.outcome?.kind === "open" ||
    assessment.outcome?.kind === "unassessed"
  )
    return withheld;

  const objective =
    mode === "codex" ? bound?.prediction?.objective : report?.objective;

  if (
    objective?.status !== "fulfilled" ||
    (report?.objective && report.objective.status !== "fulfilled") ||
    (assessment.objective && assessment.objective.status !== "fulfilled") ||
    (pendingObjective && objective.goal !== pendingObjective)
  )
    return {
      ...withheld,
      outcome: { kind: "unassessed" },
      reason: pendingObjective
        ? "The outstanding conversation objective has not been verified."
        : "No completion report or prediction verifies the whole conversation objective.",
    };

  const latest =
    commitments?.reduce((max, task) => Math.max(max, task.requestSeq), 0) ?? 0;

  const matches = (items: typeof commitments) =>
    JSON.stringify(commitments) ===
    JSON.stringify(
      items?.map((item, index) => ({
        ...item,
        requestSeq: item.requestSeq || latest,

        referenceSeq:
          item.referenceSeq === 0
            ? latest
            : item.referenceSeq === null && item.status === "verified"
              ? commitments?.[index]?.referenceSeq
              : item.referenceSeq,
      })),
    );

  if (
    changed ||
    !commitments?.length ||
    commitments.some((item) => item.status === "open" || !item.evidence) ||
    ((report?.kind === "action" ||
      bound?.prediction?.kind === "action" ||
      assessment.outcome?.kind === "action") &&
      !commitments.some(
        (item) =>
          item.requestSeq === latest &&
          item.status === "verified" &&
          item.referenceSeq !== null,
      )) ||
    !matches(objective.commitments) ||
    (report?.objective && !matches(report.objective.commitments)) ||
    (assessment.objective && !matches(assessment.objective.commitments))
  )
    return {
      ...withheld,
      reason: changed
        ? "Work changed after the last completed turn."
        : "Every requested task needs current verification or an explicit cancellation.",
    };

  if (
    mode === "codex" &&
    bound?.prediction?.provider === "codex" &&
    bound.prediction.basis === assessment.basis
  )
    return {
      ...assessment,
      objective,
      outcome: { kind: bound.prediction.kind },
    };

  if (
    mode === "same-chat" &&
    report?.kind &&
    bound?.prediction?.provider !== "codex"
  )
    return {
      ...assessment,
      objective,
      reason: report.evidence,
      recap: report.outcome,
      outcome: { kind: report.kind },
    };

  return {
    ...withheld,
    outcome: { kind: "unassessed" },
    reason:
      mode === "codex"
        ? "No current Fixed Codex prediction verifies the requested outcome."
        : "No current completion report verifies the requested outcome.",
  };
}

const hour = 60 * 60_000;

export function archiveDelayReason(
  completedAt: number,
  kind: "action" | "informational",
  now: number,
): string | undefined {
  if (!Number.isSafeInteger(completedAt) || completedAt <= 0)
    return "The completion time could not be verified.";

  const age = now - completedAt;

  if (kind === "informational")
    return age < 24 * hour
      ? "Archive suggestions wait 24 hours after an informational reply."
      : undefined;

  return age < hour
    ? "Archive suggestions wait an hour after a completed action."
    : undefined;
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
    completedAt: number;
    turnId: string;
    isReport: number;
    value: string;
  }>(sql`
    SELECT outcome.thread_id AS threadId,
      json_extract(requested.value, '$.requestSeq') AS requestSeq,
      outcome.sequence AS completionSeq, outcome.created_at AS completedAt,
      outcome.turn_id AS turnId, receipt.value,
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

    const entry: BoundEvidence = evidence.get(row.threadId) ?? {
      completedAt: row.completedAt,
    };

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
          kind: prediction.state.archiveReadiness.kind,
          objective: prediction.state.archiveReadiness.objective,
        };
    }

    evidence.set(row.threadId, entry);
  }

  return { evidence, mode };
}
