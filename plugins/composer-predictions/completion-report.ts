import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { PredictionState } from "./contract";

const storedText = z.string().trim().min(1).max(400);

const outcomeText = z
  .string()
  .trim()
  .min(1)
  .max(140)
  .describe(
    "What this chat accomplished, result first, in one terse plain-English phrase for a busy CTO (aim <= 80 chars, max 140). No commit SHAs, file paths, URLs, commands, HTTP codes, or internal IDs.",
  );

const evidenceText = z
  .string()
  .trim()
  .min(1)
  .max(140)
  .describe(
    "How the result was verified — one terse plain-English verification phrase (aim <= 80 chars, max 140), e.g. 'Live on web and macOS' or 'Tests and build passed'. No SHAs, file paths, commands, version dumps, HTTP codes, or URLs.",
  );

const blockerText = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .describe(
    "What blocks finishing and who or what unblocks it, in one terse plain-English phrase (aim <= 90 chars, max 160). No logs, paths, or IDs.",
  );

const nextText = z
  .string()
  .trim()
  .min(1)
  .max(140)
  .describe(
    "Single concrete next step in plain English (aim <= 80 chars, max 140).",
  );

const suggestedReplySchema = z.string().trim().min(1).max(4_000);

const reportSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("complete"),
      kind: z
        .enum(["action", "informational"])
        .describe(
          "Use action only for a verified requested implementation or operational change. Answers, investigations, recommendations, reviews, plans and drafts are informational.",
        ),
      outcome: outcomeText,
      evidence: evidenceText,
    })
    .strict(),
  z
    .object({
      status: z.literal("open"),
      blocker: blockerText,
      next: nextText,
    })
    .strict(),
]);

const storedReportSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("complete"),
      kind: z.enum(["action", "informational"]).optional(),
      outcome: storedText,
      evidence: storedText,
    })
    .strict(),
  z
    .object({
      status: z.literal("open"),
      blocker: storedText,
      next: storedText,
    })
    .strict(),
]);

const receiptSchema = z.object({
  turnId: z.string().min(1),
  requestSeq: z.number().int().positive(),
  report: storedReportSchema,
  suggestedReply: suggestedReplySchema.optional(),
  alternateReply: suggestedReplySchema.optional(),
});

const toolName = "report_chat_outcome";

type ThreadEvents = PluginApi["sdk"]["threads"]["events"];

type ThreadEvent = Awaited<ReturnType<ThreadEvents["list"]>>[number];

type CompletedTurn = Extract<ThreadEvent, { type: "turn/completed" }>;

function key(threadId: string) {
  return `completion-report:v1:${threadId}`;
}

export function sameChatReply(
  readiness: PredictionState["archiveReadiness"],
  report: {
    suggestedReply: string | null;
    alternateReply: string | null;
  } | null,
  owned: boolean,
  force?: { previous: string | null },
): string | null {
  if (owned && !force) return null;

  const drafts = owned
    ? [
        "What progress has the current work made?",
        "What are we waiting for, and how will we know when it finishes?",
      ]
    : [
        report?.suggestedReply,
        report?.alternateReply,
        readiness?.recap
          ? readiness.ready
            ? `You reported “${readiness.recap}” How can I verify that?`
            : `You proposed “${readiness.recap}” What needs to happen first?`
          : null,
        readiness
          ? readiness.ready
            ? `What does this check cover, and what remains unverified? “${readiness.reason}”`
            : `What are my options for resolving this blocker? “${readiness.reason}”`
          : null,
      ];

  const next = drafts.find((draft) => draft && draft !== force?.previous);

  if (next) return next;

  if (!force) return null;

  const clarify =
    "What assumptions in your last answer could change the conclusion?";

  return force.previous === clarify
    ? "How can I verify your last answer?"
    : clarify;
}

export function registerCompletionReports(
  api: PluginApi,
  usesSameChat: () => boolean,
) {
  async function latestRequest(
    threadId: string,
    signal: AbortSignal,
    beforeSeq?: number,
  ) {
    const [request] = await api.sdk.threads.events.list({
      threadId,
      types: ["client/turn/requested"],
      order: "desc",
      limit: "1",
      ...(beforeSeq === undefined ? {} : { beforeSeq: String(beforeSeq) }),
      signal,
    });

    return request?.type === "client/turn/requested" ? request : null;
  }

  api.agents.registerTool({
    name: toolName,
    description:
      "Record this chat's outcome separately from the reply for Omnyo's archive assessment.",
    instructions:
      "In a separate tool call before writing your final reply text (never in the same message as or after your final reply), report complete with the outcome and verification, or open with the material blocker and next step. For complete, use kind action only if this request actually implemented and verified a change or performed a requested operation. Use informational for answers, read-only investigations, reviews, recommendations, plans and drafts, even when tools were used or an earlier request changed something. A later request to implement the advice can qualify as action. Partial or unverified work stays open. Use the fewest plain words (aim <= 80 chars each): no commit SHAs, file paths, URLs, commands, HTTP codes, version dumps, or raw logs. Use the tool for bookkeeping and answer the user normally. Keep private content and credentials out of the report.",
    presentation: { suppress: true },
    parameters: z.strictObject({
      report: reportSchema,
      suggestedReply: suggestedReplySchema,
      alternateReply: suggestedReplySchema,
    }),
    async execute(
      { report, suggestedReply, alternateReply },
      { threadId, signal },
    ) {
      const [started, completed, [accepted], request] = await Promise.all([
        api.sdk.threads.events.list({
          threadId,
          types: ["turn/started"],
          order: "desc",
          limit: "20",
          signal,
        }),
        api.sdk.threads.events.list({
          threadId,
          types: ["turn/completed"],
          order: "desc",
          limit: "20",
          signal,
        }),
        api.sdk.threads.events.list({
          threadId,
          types: ["turn/input/accepted"],
          order: "desc",
          limit: "1",
          signal,
        }),
        latestRequest(threadId, signal),
      ]);

      const current = started.find(
        (event) =>
          event.type === "turn/started" && !event.data.parentToolCallId,
      );

      const turn = current?.scope.kind === "turn" ? current.scope.turnId : null;

      if (
        current === undefined ||
        turn === null ||
        request === null ||
        request.data.maintenance !== undefined ||
        accepted?.type !== "turn/input/accepted" ||
        accepted.scope.kind !== "turn" ||
        accepted.scope.turnId !== turn ||
        accepted.seq <= request.seq ||
        accepted.data.clientRequestId !== request.data.requestId ||
        completed.some(
          (event) =>
            event.seq > current.seq &&
            event.scope.kind === "turn" &&
            event.scope.turnId === turn,
        )
      )
        throw new Error("No active chat turn for this report");
      signal.throwIfAborted();
      await api.storage.kv.set(key(threadId), {
        turnId: turn,
        requestSeq: request.seq,
        report,
        ...(usesSameChat() ? { suggestedReply, alternateReply } : {}),
      });

      return JSON.stringify({ ok: true });
    },
  });
  api.agents.configure(({ thread }) => {
    const active =
      usesSameChat() &&
      thread.parentThreadId === null &&
      thread.experimental_visibility === "visible";

    return {
      skills: [],
      tools: active ? [toolName] : [],
      ...(active
        ? {
            instructions:
              "When reporting this turn's outcome with report_chat_outcome, include suggestedReply and a distinct alternateReply, even when work is complete. Draft specific next messages in the user's voice for review. For finished work, suggest a useful check or clarification grounded in the result. Do not invent consent, repeat the request, or restart paused work. Keep it within the agreed scope and leave out credentials and private details. These are drafts only.",
          }
        : {}),
    };
  });

  return {
    async read(
      threadId: string,
      completed: CompletedTurn,
      signal: AbortSignal,
    ): Promise<{
      readiness: NonNullable<PredictionState["archiveReadiness"]>;
      suggestedReply: string | null;
      alternateReply: string | null;
    } | null> {
      if (
        completed.scope.kind !== "turn" ||
        completed.data.status !== "completed"
      )
        return null;

      const receipt = receiptSchema.safeParse(
        await api.storage.kv.get(key(threadId)),
      ).data;

      if (!receipt || receipt.turnId !== completed.scope.turnId) return null;
      let request = await latestRequest(threadId, signal);

      while (
        request !== null &&
        request.seq > completed.seq &&
        request.data.maintenance !== undefined
      )
        request = await latestRequest(threadId, signal, request.seq);

      if (
        request?.seq !== receipt.requestSeq ||
        request.seq >= completed.seq ||
        request.data.maintenance !== undefined
      )
        return null;
      const { report } = receipt;

      return {
        suggestedReply: receipt.suggestedReply ?? null,
        alternateReply: receipt.alternateReply ?? null,
        readiness:
          report.status === "complete"
            ? {
                ready: report.kind === "action",
                ...(report.kind && { kind: report.kind }),
                reason: report.evidence,
                recap: report.outcome,
                waitingOn: null,
                ask: null,
              }
            : {
                ready: false,
                reason: report.blocker,
                recap: report.next,
                waitingOn: null,
                ask: null,
              },
      };
    },
    forget: (threadId: string) => api.storage.kv.delete(key(threadId)),
  };
}
