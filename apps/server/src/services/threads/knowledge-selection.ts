import { privateKnowledgeRequest } from "./private-knowledge.js";
import { botDigest } from "./bot-ledger.js";
import type { KnowledgeCore } from "../plugins/bot-source-registry.js";
import { createHash } from "node:crypto";
import {
  getProject,
  getThread,
  isPrivateBotThread,
  type DbConnection,
} from "@omnyo/db";
import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import { ApiError } from "../../errors.js";
import { shapeThreadMessageResponse } from "./timeline-response-shaping.js";

export function createKnowledgeCore(db: DbConnection): KnowledgeCore {
  return {
    request: (id) => privateKnowledgeRequest(db, id),
    project(user, projectId) {
      const project = getProject(db, projectId);

      return project?.ownerUserId === user && project.deletedAt === null
        ? project.name
        : null;
    },
    selection: (actor, projectId, span) =>
      knowledgeSelection(db, actor, projectId, span),
    protectedThread: (id) => isPrivateBotThread(db, id),
    readerOwner({ threadId, projectId, protectionScope }) {
      if (
        protectionScope?.audience !== "private" ||
        protectionScope.purpose !== "private-ask"
      )
        return null;
      const thread = getThread(db, threadId);

      return thread?.projectId === projectId &&
        thread.protectionDigest === botDigest(protectionScope) &&
        thread.protectionScopeJson === JSON.stringify(protectionScope) &&
        thread.deletedAt === null &&
        thread.archivedAt === null
        ? thread.ownerUserId
        : null;
    },
  };
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

type Selection = Parameters<
  NonNullable<NonNullable<BotSourceDirectory["knowledge"]>["selection"]>
>[2];

export function knowledgeSelection(
  db: DbConnection,
  userId: string,
  projectId: string,
  selection: Selection,
) {
  const { threadId, messageId, revision, start, end, digest } = selection;
  const seq = Number(messageId);

  if (
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    String(seq) !== messageId ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end - start > 400
  )
    return null;
  const thread = getThread(db, threadId);

  if (
    !thread ||
    thread.ownerUserId !== userId ||
    thread.projectId !== projectId ||
    thread.deletedAt !== null ||
    isPrivateBotThread(db, threadId)
  )
    return null;
  const project = getProject(db, projectId);

  if (!project || project.ownerUserId !== userId || project.deletedAt !== null)
    return null;

  try {
    const { message } = shapeThreadMessageResponse(db, thread, {
      seq,
      before: 0,
      after: 0,
      includeClearedContextHistory: false,
      completedTurnDisplay: "collapse",
      maxSeq: Number.MAX_SAFE_INTEGER,
    });

    const text = message.text;
    const literal = text.slice(start, end);

    if (
      message.threadId !== threadId ||
      message.messageSeq !== seq ||
      end > text.length ||
      (message.role === "assistant" && message.status === "streaming") ||
      literal.trim() !== literal ||
      /[\uD800-\uDFFF]/u.test(literal) ||
      text.indexOf(literal) !== start ||
      text.lastIndexOf(literal) !== start ||
      sha(text) !== revision ||
      sha(literal) !== digest
    )
      return null;

    return { literal, observedAt: message.createdAt };
  } catch (error) {
    if (error instanceof ApiError && error.body.code === "message_not_found")
      return null;
    throw error;
  }
}
