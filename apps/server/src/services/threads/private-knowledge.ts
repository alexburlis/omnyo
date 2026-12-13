import type { BotIntent } from "@omnyo/domain";
import {
  dispatchWithMemory,
  requireCurrentContext,
  type MemoryBoundary,
} from "./bot-memory-context.js";
import type { createBotSourceRegistry } from "../plugins/bot-source-registry.js";
import { botReservations, getThread, type DbConnection } from "@omnyo/db";
import { eq } from "drizzle-orm";
import { botDigest, threadScope } from "./bot-ledger.js";

export function privateKnowledgeRequest(db: DbConnection, requestId: string) {
  const row = db
    .select()
    .from(botReservations)
    .where(eq(botReservations.id, requestId))
    .get();

  if (!row?.threadId || row.handedAt === null) return null;
  const i = row.intent;

  if (
    i.kind !== "turn" ||
    i.audience !== "private" ||
    i.purpose !== "private-ask" ||
    i.mode !== "interactive" ||
    i.destination.startsWith("side-chat/") ||
    i.executionConfinement ||
    i.rule ||
    i.parentId ||
    row.digest !== botDigest(i) ||
    row.workspaceId !== i.workspaceId ||
    row.operationKey !== i.operationKey
  )
    return null;
  const thread = getThread(db, row.threadId);
  const scope = threadScope(i);

  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.projectId !== i.projectId ||
    thread.protectionScopeJson !== JSON.stringify(scope) ||
    thread.protectionDigest !== botDigest(scope)
  )
    return null;

  return {
    requestId,
    threadId: thread.id,
    ownerUserId: thread.ownerUserId,
    settled: row.settledAt !== null,
    operationKey: i.operationKey,
    workspaceId: i.workspaceId,
    botId: i.botId,
    projectId: i.projectId,
    assignmentId: i.assignmentId,
    generation: i.generation,
    assignmentRevision: i.assignmentRevision,
    contextDigest: i.contextDigest,
  };
}

type Registry = ReturnType<typeof createBotSourceRegistry>;

export async function deliverPrivateQuestion(
  registry: Registry,
  binding: { requestId: string; threadId: string; intent: BotIntent },
  reviewed: { role: string; input: string },
  current: () => boolean,
  interrupt: () => void,
  send: (instructions: string, input: string) => Promise<Response>,
  answer: (response: Response, current: () => boolean) => Promise<string>,
) {
  const { requestId, threadId, intent } = binding;

  const input: {
    question: string;
    evidence: { id: string; revision: string; text: string }[];
  } = JSON.parse(reviewed.input);

  const recall =
    /^\s*(?:recall\b|review knowledge\b|what (?:do you remember|did (?:we|I) (?:choose|decide|say))\b)/iu.test(
      input.question,
    );

  const owner = registry.privateRecall();
  const service = owner?.(requestId, input.question, recall, interrupt);
  const contextId = botDigest(["fresh-private-ask", requestId]);

  const boundary: MemoryBoundary = {
    binding: {
      requestId,
      contextId,
      threadId,
      turnId: intent.operationKey,
      scopeDigest: botDigest(threadScope(intent)),
    },
    memory: service ? { kind: "ready", service } : { kind: "missing" },
    current: () => current() && registry.privateRecall() === owner,
    route: { kind: "fresh" },
    requiresKnowledge: recall,
    isolated:
      intent.route.tools.length === 0 && intent.route.roots.length === 0,
    nativeMemoryDisabled: true,
  };

  let response: Response | undefined;

  try {
    const result = await dispatchWithMemory({
      resolve: () => boundary,
      interrupt,
      clear: () => false,
      freshInputs: () => ({
        role: reviewed.role,
        question: input.question,
        evidence: input.evidence,

        space: {
          remaining: 200000,
          instructionSpace: reviewed.role.length,
          observations: reviewed.input.length + 512,
          reply: 32768,
        },
      }),
      async send(envelope) {
        const text = JSON.stringify({
          question: envelope.question,
          evidence: envelope.sources,
        });

        if (text.length > 200000 || !boundary.current())
          throw new Error("Review the current private request.");
        response = await send(envelope.role, text);

        const accepted =
          response.ok &&
          !!response.body &&
          response.headers
            .get("content-type")
            ?.startsWith("text/event-stream") === true;

        return { requestId, contextId, accepted };
      },
    });

    if (result.kind === "held") throw new Error(result.reason);

    if (!response) throw new Error("Private request was not delivered.");

    const text = await answer(
      response,
      () => boundary.current() && (!service || service.current()),
    );

    requireCurrentContext(boundary, interrupt);

    return text;
  } finally {
    service?.close();

    if (response?.body && !response.bodyUsed && !response.body.locked)
      await response.body.cancel();
  }
}
