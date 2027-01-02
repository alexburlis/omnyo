import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  type DbQueryConnection,
  type DbTransaction,
  getActiveStoredTurnId,
  getProject,
  getStoredTurnRequestEventForTurn,
  getThread,
  getThreadPluginMetadata,
  isPrivateBotThread,
  listPendingInteractionsByThread,
  pendingInteractions,
  listPluginThreadMetadata,
  threadPluginMetadata,
  threadQuestions,
  threads,
} from "@omnyo/db";
import type { LinkedQuestion, ThreadQuestion } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import { parseStoredTurnRequestEvent } from "../threads/thread-events.js";

const namespace = "omnyo-core-question-links";

const id = z.string().min(1);

const origin = z.object({ sourceThreadId: id, requestId: id });

type Origin = z.infer<typeof origin>;

const record = z.object({
  questions: z.array(
    origin.extend({
      kind: z.enum(["native", "provider"]),
      questionId: id,
      revision: z.number().int().positive(),
    }),
  ),
});

type RecordState = z.infer<typeof record>;

type Ref = RecordState["questions"][number];

function read(db: DbQueryConnection, threadId: string): RecordState {
  const { metadata } = getThreadPluginMetadata(db, threadId, namespace);

  return record.safeParse(metadata).data ?? { questions: [] };
}

function store(db: DbQueryConnection, threadId: string, state: RecordState) {
  const metadataJson = JSON.stringify(state);
  db.insert(threadPluginMetadata)
    .values({ threadId, pluginId: namespace, metadataJson })
    .onConflictDoUpdate({
      target: [threadPluginMetadata.threadId, threadPluginMetadata.pluginId],
      set: { metadataJson },
    })
    .run();
}

function peer(db: DbQueryConnection, threadId: string) {
  const t = getThread(db, threadId);

  if (
    !t ||
    t.visibility !== "visible" ||
    t.deletedAt !== null ||
    t.archivedAt !== null ||
    t.shelvedAt !== null ||
    t.pluginHome ||
    t.originKind !== null ||
    t.parentThreadId !== null ||
    t.launchedByThreadId !== null ||
    isPrivateBotThread(db, t.id) ||
    getProject(db, t.projectId)?.deletedAt !== null
  )
    return null;

  return t;
}

function sharedTarget(
  db: DbQueryConnection,
  threadId: string,
  sourceThreadId: string,
  owner?: string,
) {
  if (threadId === sourceThreadId) return null;
  const target = peer(db, threadId);

  if (!target || (owner !== undefined && target.ownerUserId !== owner))
    return null;
  const source = peer(db, sourceThreadId);

  return source && !source.quiet && source.ownerUserId === target.ownerUserId
    ? target
    : null;
}

export function acceptedQuestionOrigin(
  db: DbQueryConnection,
  threadId: string,
  turnId: string | null,
): Origin | null {
  if (!turnId) return null;
  const row = getStoredTurnRequestEventForTurn(db, { threadId, turnId });

  if (!row) return null;
  const request = parseStoredTurnRequestEvent(row);

  const sourceThreadId =
    request.initiator === "system" && request.senderThreadId === null
      ? request.interactionSenderThreadId
      : request.senderThreadId;

  return sourceThreadId
    ? { sourceThreadId, requestId: request.requestId }
    : null;
}

export function questionOrigin(
  db: DbQueryConnection,
  threadId: string,
  turnId = getActiveStoredTurnId(db, threadId),
): Origin | null {
  const source = acceptedQuestionOrigin(db, threadId, turnId);

  return source && sharedTarget(db, threadId, source.sourceThreadId)
    ? source
    : null;
}

export function linkQuestions(
  db: DbTransaction,
  threadId: string,
  source: Origin,
  questions: Omit<Ref, keyof Origin>[],
) {
  if (questions.length === 0) return;
  const state = read(db, threadId);

  const active = new Set(
    [
      ...db
        .select({ id: threadQuestions.id })
        .from(threadQuestions)
        .where(
          and(
            eq(threadQuestions.threadId, threadId),
            eq(threadQuestions.state, "open"),
          ),
        )
        .all(),
      ...listPendingInteractionsByThread(db, {
        threadId,
        statuses: ["pending", "resolving"],
      }),
    ].map((q) => q.id),
  );

  const links = state.questions.filter(
    (q) =>
      active.has(q.questionId) &&
      !questions.some((newer) => newer.questionId === q.questionId),
  );

  store(db, threadId, {
    ...state,
    questions: [...links, ...questions.map((q) => ({ ...q, ...source }))],
  });
}

export function updateLinkedRevision(
  db: DbTransaction,
  threadId: string,
  questionId: string,
  revision: number,
) {
  const state = read(db, threadId);

  const old = state.questions.find(
    (q) => q.kind === "native" && q.questionId === questionId,
  );

  if (!old) return;
  const current = questionOrigin(db, threadId);

  if (
    current?.requestId !== old.requestId ||
    current.sourceThreadId !== old.sourceThreadId
  )
    return;
  old.revision = revision;
  store(db, threadId, state);
}

export function hasLinkedProviderQuestion(
  db: DbQueryConnection,
  threadId: string,
  interactionId: string,
) {
  return read(db, threadId).questions.some(
    (q) => q.kind === "provider" && q.questionId === interactionId,
  );
}

export function linkedQuestions(
  db: DbQueryConnection,
  owner: string,
  native: readonly ThreadQuestion[],
): LinkedQuestion[] {
  const open = new Map(native.map((q) => [q.id, q]));

  const provider = db
    .select({
      threadId: pendingInteractions.threadId,
      id: pendingInteractions.id,
    })
    .from(pendingInteractions)
    .innerJoin(threads, eq(threads.id, pendingInteractions.threadId))
    .where(
      and(
        eq(threads.ownerUserId, owner),
        eq(pendingInteractions.originKind, "provider"),
        inArray(pendingInteractions.status, ["pending", "resolving"]),
      ),
    )
    .all();

  const providers = new Map(provider.map((row) => [row.id, row.threadId]));
  const targets = new Set([...provider, ...native].map((q) => q.threadId));
  const rows = listPluginThreadMetadata(db, namespace, [...targets]);
  const links: LinkedQuestion[] = [];

  for (const { threadId, metadata } of rows.threads) {
    const state = record.safeParse(metadata).data;

    if (!state) continue;

    for (const q of state.questions) {
      const current = open.get(q.questionId);

      if (
        q.kind === "provider"
          ? providers.get(q.questionId) !== threadId
          : current?.threadId !== threadId || current.revision !== q.revision
      )
        continue;
      const t = sharedTarget(db, threadId, q.sourceThreadId, owner);

      if (t)
        links.push({
          ...q,
          threadId,
          projectId: t.projectId,
          title: t.title?.trim() || t.titleFallback?.trim() || "Untitled chat",
        });
    }
  }

  return links;
}

export function requireQuestionLink(
  db: DbQueryConnection,
  owner: string,
  threadId: string,
  source: Origin,
  items: readonly Omit<Ref, keyof Origin>[],
) {
  const refs = read(db, threadId).questions;

  if (
    !sharedTarget(db, threadId, source.sourceThreadId, owner) ||
    items.length === 0 ||
    !items.every((item) =>
      refs.some(
        (q) =>
          q.sourceThreadId === source.sourceThreadId &&
          q.requestId === source.requestId &&
          q.questionId === item.questionId &&
          q.kind === item.kind &&
          q.revision === item.revision,
      ),
    )
  )
    throw new ApiError(
      409,
      "invalid_request",
      "This question is no longer available here. Check the original chat.",
    );
}
