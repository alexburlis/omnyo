import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  botReservations,
  createQueuedThreadMessageInTransaction,
  deleteClaimedQueuedThreadMessageBatchInTransaction,
  getQueuedThreadMessage,
  queuedThreadMessages,
  threadQuestions,
  type DbConnection,
} from "@omnyo/db";
import type { createBotSourceRegistry } from "../plugins/bot-source-registry.js";
import { botDigest } from "../threads/bot-ledger.js";

export interface PrivateWorkerAnswerTransport {
  accepts(threadId: string, requestId: string): boolean;
  deliver(
    threadId: string,
    requestId: string,
    text: string,
  ): Promise<(committed: boolean) => void>;
  changed(threadId: string): void;
}

export function privateWorkerQuestions(
  db: DbConnection,
  registry: ReturnType<typeof createBotSourceRegistry>,
  transport: PrivateWorkerAnswerTransport,
): WorkerQuestions {
  function binding(threadId: string) {
    const row = db
      .select()
      .from(botReservations)
      .where(eq(botReservations.threadId, threadId))
      .orderBy(desc(botReservations.reservedAt), desc(sql`rowid`))
      .get();

    if (!row || row.intent.destination !== "side-chat/" + row.operationKey)
      return null;

    return {
      fence: botDigest([row.digest, row.id, threadId]),
      current: registry.currentWorker(row.operationKey, threadId, row.id),
      requestId: row.id,
      route: row.intent.route,
    };
  }

  function check(threadId: string, fence: string) {
    const state = binding(threadId);

    if (!state?.current || state.fence !== fence)
      throw new ApiError(409, "invalid_request", "Worker assignment changed.");

    return state;
  }

  function unavailable(): never {
    throw new ApiError(
      409,
      "bot_policy_hold",
      "Answer delivery could not be verified. The question stays open. Review the worker in Workflows.",
    );
  }

  const deliveries = new Map<string, Promise<void>>();

  return {
    confirmDelivery: true,
    binding,
    changed: transport.changed,
    enqueue(tx, { threadId, fence, text, questions }) {
      const { requestId, route } = check(threadId, fence);

      if (!transport.accepts(threadId, requestId)) return unavailable();

      const queue = createQueuedThreadMessageInTransaction(tx, {
        threadId,
        content: [{ type: "text", text, mentions: [] }],
        model: route.model,
        reasoningLevel: route.reasoningLevel,
        permissionMode: route.permissionMode,
        serviceTier: "default",
        waitingOn: { kind: "thread-busy" },
        sendAt: null,
        payload: { kind: "inline" },
        systemNotice: null,
      });

      const scope = { threadId, fence, questions };
      tx.update(queuedThreadMessages)
        .set({
          protectionScopeJson: JSON.stringify(scope),
          protectionDigest: botDigest([scope, queue.content]),
        })
        .where(eq(queuedThreadMessages.id, queue.id))
        .run();

      return queue;
    },
    dispatch(threadId, id, fence) {
      const { requestId } = check(threadId, fence);
      const pending = deliveries.get(id);

      if (pending) return pending;
      const queue = getQueuedThreadMessage(db, id);

      if (
        !queue?.protectionScopeJson ||
        queue.threadId !== threadId ||
        queue.claimedAt !== null ||
        !transport.accepts(threadId, requestId)
      )
        return unavailable();

      const scope = JSON.parse(queue.protectionScopeJson) as {
        threadId: string;
        fence: string;
        questions: { id: string; revision: number }[];
      };

      const part = JSON.parse(queue.content)[0] as {
        type: string;
        text: string;
      };

      if (
        scope.threadId !== threadId ||
        scope.fence !== fence ||
        botDigest([scope, queue.content]) !== queue.protectionDigest ||
        part.type !== "text" ||
        typeof part.text !== "string"
      )
        return unavailable();

      const claimToken = "worker-answer/" + fence;

      const claimed = db
        .update(queuedThreadMessages)
        .set({ claimToken, claimedAt: Date.now() })
        .where(
          and(
            eq(queuedThreadMessages.id, id),
            isNull(queuedThreadMessages.claimedAt),
          ),
        )
        .run();

      if (!claimed.changes) return unavailable();

      const sent = transport
        .deliver(threadId, requestId, part.text)
        .then((confirm) => {
          try {
            db.transaction(
              (tx) => {
                check(threadId, fence);

                for (const question of scope.questions) {
                  const state = tx
                    .select()
                    .from(threadQuestions)
                    .where(
                      and(
                        eq(threadQuestions.threadId, threadId),
                        eq(threadQuestions.id, question.id),
                        eq(threadQuestions.revision, question.revision),
                      ),
                    )
                    .get();

                  if (!state) return unavailable();

                  if (state.state === "skipped" && !state.queuedMessageId)
                    continue;

                  if (state.state !== "open" || state.queuedMessageId !== id)
                    return unavailable();
                  tx.update(threadQuestions)
                    .set({ state: "answered", updatedAt: Date.now() })
                    .where(eq(threadQuestions.id, question.id))
                    .run();
                }

                if (
                  !deleteClaimedQueuedThreadMessageBatchInTransaction(tx, {
                    queuedMessages: [{ id, claimToken }],
                  })
                )
                  return unavailable();
              },
              { behavior: "immediate" },
            );
            confirm(true);
          } catch (error) {
            confirm(false);
            throw error;
          }
        })
        .catch(() => unavailable())
        .finally(() => deliveries.delete(id));

      deliveries.set(id, sent);

      return sent;
    },
  };
}

import { createHash, randomUUID } from "node:crypto";
import type { DbTransaction } from "@omnyo/db";
import type { AttentionCommand } from "@omnyo/server-contract";
import type { InboxActor } from "../inbox/actor.js";
import { ApiError } from "../../errors.js";

export type QuestionAuthority =
  | { kind: "interactive"; verified: () => boolean }
  | { kind: "native"; invokingThreadId: string };

export interface WorkerQuestions {
  confirmDelivery?: true;
  changed?(threadId: string): void;
  binding(threadId: string): { fence: string; current: boolean } | null;
  enqueue(
    tx: DbTransaction,
    answer: {
      threadId: string;
      fence: string;
      text: string;
      questions: { id: string; revision: number }[];
    },
  ): { id: string; threadId: string };
  dispatch(
    threadId: string,
    queuedMessageId: string,
    fence: string,
  ): Promise<void>;
}

export function markedThread(thread: object) {
  return (
    ("protectionDigest" in thread && thread.protectionDigest != null) ||
    ("protectionScopeJson" in thread && thread.protectionScopeJson != null)
  );
}

function fencePrefix(threadId: string, fence: string) {
  return (
    "question_worker_" +
    createHash("sha256")
      .update(JSON.stringify([threadId, fence]))
      .digest("hex") +
    "_"
  );
}

export function questionId(threadId: string, fence?: string) {
  return (fence ? fencePrefix(threadId, fence) : "question_") + randomUUID();
}

export function visibleQuestion(
  owner: WorkerQuestions | undefined,
  threadId: string,
  id: string,
) {
  const binding = owner?.binding(threadId);

  return binding
    ? binding.current && id.startsWith(fencePrefix(threadId, binding.fence))
    : !id.startsWith("question_worker_");
}

export function workerQuestionAccess(
  owner: WorkerQuestions | undefined,
  threadId: string,
  command: AttentionCommand,
  actor: InboxActor,
  authority: QuestionAuthority | undefined,
) {
  const binding = owner?.binding(threadId);

  const targets =
    command.action === "answers"
      ? command.answers
      : "id" in command && command.action !== "clear"
        ? [command]
        : [];

  if (targets.some(({ id }) => !visibleQuestion(owner, threadId, id)))
    throw new ApiError(409, "invalid_request", "Worker assignment changed.");

  if (!binding || !owner) return null;

  const check = () => {
    const current = owner.binding(threadId);

    if (
      !binding.fence ||
      !binding.current ||
      !current?.current ||
      current.fence !== binding.fence
    )
      throw new ApiError(409, "invalid_request", "Worker assignment changed.");

    const human =
      actor.kind === "owner" &&
      authority?.kind === "interactive" &&
      authority.verified();

    const self =
      actor.kind === "thread" &&
      actor.threadId === threadId &&
      authority?.kind === "native" &&
      authority.invokingThreadId === threadId;

    const answering = ["answer", "answers", "skip"].includes(command.action);

    if (
      !(answering ? human : self) ||
      (command.action === "open" &&
        command.questions.some((q) => q.delegable)) ||
      (command.action === "update" && command.question.delegable)
    )
      throw new ApiError(
        403,
        "owner_only",
        "Use the original worker and a verified owner.",
      );
  };

  check();

  return { check, owner, fence: binding.fence };
}
