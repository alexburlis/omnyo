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

export const reportSubmissionSchema = z.strictObject({
  report: reportSchema,
  suggestedReply: suggestedReplySchema.describe(
    "First draft of the next message the USER would type and send to you next (written in the user's voice — e.g. a follow-up question, instruction, check, or approval). Never write your own assistant reply, answer, summary, or TL;DR.",
  ),
  alternateReply: suggestedReplySchema.describe(
    "A distinct second draft of the next message the USER would type and send to you next (written in the user's voice, taking a different reasonable follow-up direction). Never write your own assistant reply, answer, summary, or TL;DR.",
  ),
});

const toolName = "report_chat_outcome";

const CLI_FALLBACK_INSTRUCTION =
  'If report_chat_outcome is unavailable in your tool list, run omnyo composer-predictions report --report-stdin with one JSON line in a quoted heredoc: {"report":{"status":"complete","kind":"action"|"informational","outcome":"...","evidence":"..."}|{"status":"open","blocker":"...","next":"..."},"suggestedReply":"...","alternateReply":"..."}.';

type ThreadEvents = PluginApi["sdk"]["threads"]["events"];

type ThreadEvent = Awaited<ReturnType<ThreadEvents["list"]>>[number];

type CompletedTurn = Extract<ThreadEvent, { type: "turn/completed" }>;

function key(threadId: string) {
  return `completion-report:v1:${threadId}`;
}

export function sameChatReply(
  report: {
    suggestedReply: string | null;
    alternateReply: string | null;
  } | null,
  owned: boolean,
  force?: { previous: string | null; shown?: ReadonlySet<string> },
): string | null {
  if (owned && !force) return null;

  const drafts = [report?.suggestedReply, report?.alternateReply]
    .map((draft) => draft?.trim() ?? "")
    .filter((draft) => draft.length > 0);

  return (
    drafts.find(
      (draft) => draft !== force?.previous && !force?.shown?.has(draft),
    ) ?? null
  );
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

  async function submit(
    threadId: string,
    payload: z.infer<typeof reportSubmissionSchema>,
    signal: AbortSignal,
  ): Promise<void> {
    const { report, suggestedReply, alternateReply } = payload;

    const recent = (
      type: "turn/started" | "turn/completed",
      before?: ThreadEvent,
    ) =>
      api.sdk.threads.events.list({
        threadId,
        types: [type],
        order: "desc",
        limit: before ? "19" : "1",
        ...(before ? { beforeSeq: String(before.seq) } : {}),
        signal,
      });

    const [[start], [finish], [accepted], request] = await Promise.all([
      recent("turn/started"),
      recent("turn/completed"),
      api.sdk.threads.events.list({
        threadId,
        types: ["turn/input/accepted"],
        order: "desc",
        limit: "1",
        signal,
      }),
      latestRequest(threadId, signal),
    ]);

    const current =
      start?.type === "turn/started" && start.data.parentToolCallId
        ? (await recent("turn/started", start)).find(
            (event) =>
              event.type === "turn/started" && !event.data.parentToolCallId,
          )
        : start;

    const turn = current?.scope.kind === "turn" ? current.scope.turnId : null;

    const closed = (event: ThreadEvent) =>
      event.scope.kind === "turn" && event.scope.turnId === turn;

    if (
      current?.type !== "turn/started" ||
      turn === null ||
      request === null ||
      request.data.maintenance !== undefined ||
      accepted?.type !== "turn/input/accepted" ||
      accepted.scope.kind !== "turn" ||
      accepted.scope.turnId !== turn ||
      accepted.seq <= request.seq ||
      accepted.data.clientRequestId !== request.data.requestId ||
      (finish &&
        finish.seq > current.seq &&
        (closed(finish) ||
          (await recent("turn/completed", finish)).some(
            (event) => event.seq > current.seq && closed(event),
          )))
    )
      throw new Error("No active chat turn for this report");
    signal.throwIfAborted();
    await api.storage.kv.set(key(threadId), {
      turnId: turn,
      requestSeq: request.seq,
      report,
      ...(usesSameChat() ? { suggestedReply, alternateReply } : {}),
    });
  }

  api.agents.registerTool({
    name: toolName,
    description:
      "Send three top-level fields. Put status and its supporting fields inside report. Put suggestedReply and alternateReply beside it as distinct next messages in the user's voice.",
    instructions: `Before writing your final reply text (batch in the same tool turn as glance_set or your final tool calls; never put the report in your final reply prose), report complete with the outcome and verification, or open with the material blocker and next step. For complete, use kind action only if this request actually implemented and verified a change or performed a requested operation. Use informational for answers, read-only investigations, reviews, recommendations, plans and drafts, even when tools were used or an earlier request changed something. A later request to implement the advice can qualify as action. Partial or unverified work stays open. Use the fewest plain words (aim <= 80 chars each): no commit SHAs, file paths, URLs, commands, HTTP codes, version dumps, or raw logs. Use the tool for bookkeeping and answer the user normally. Keep private content and credentials out of the report. Also include suggestedReply and a distinct alternateReply: two specific next messages the user might type and send to you next, written in the user's voice — never your own assistant reply, answer, summary, or TL;DR. For finished work, suggest a useful follow-up check or clarification grounded in the result; do not invent consent, repeat the user's request, restart paused work, or include credentials or private details. ${CLI_FALLBACK_INSTRUCTION}`,
    presentation: { suppress: true },
    parameters: reportSubmissionSchema,
    async execute(payload, { threadId, signal }) {
      await submit(threadId, payload, signal);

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
            instructions: `For report_chat_outcome, put status and supporting fields in report. Limit outcome, evidence and next to 140 characters each and blocker to 160. Put suggestedReply and a distinct alternateReply beside report, even when work is complete. Draft two specific next messages the user would type and send to you next in the user's voice — never your own assistant reply, answer, summary, or TL;DR. For finished work, suggest a useful check or clarification grounded in the result. Do not invent consent, repeat the request, or restart paused work. Keep it within the agreed scope and leave out credentials and private details. These are drafts only.`,
          }
        : {}),
    };
  });

  return {
    submit,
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
