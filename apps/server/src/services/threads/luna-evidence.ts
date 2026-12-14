import {
  getProject,
  getThread,
  listStoredEventRows,
  listThreadCallbacks,
  listThreadQuestions,
  type DbConnection,
} from "@omnyo/db";
import type { RequestPrincipal } from "../../request-context.js";
import { listOpenWaits } from "../inbox/store.js";
import { resourceAccessAllowed } from "../authz/index.js";
import { redactThreadHistory } from "./thread-history-redaction.js";
import { parseStoredEvent } from "./thread-data.js";
import { readableThreadScope } from "./thread-read-access.js";

export interface LunaChatSelection {
  projectId: string;
  threadId: string;
  content:
    | { kind: "metadata" }
    | { kind: "excerpt"; sequence: number; eventId: string };
}

export interface LunaChatAccess {
  principal: RequestPrincipal;
  sessionId: string;
  current(selection: LunaChatSelection, sessionId: string): boolean;
}

export function readLunaChat(
  db: DbConnection,
  access: LunaChatAccess,
  selection: LunaChatSelection,
) {
  const { principal, sessionId } = access;
  const { projectId, threadId, content } = selection;

  if (
    principal.role !== "owner" ||
    !sessionId ||
    !access.current(selection, sessionId)
  )
    return null;
  const thread = getThread(db, threadId);
  const project = getProject(db, projectId);

  if (
    !thread ||
    thread.projectId !== projectId ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.visibility !== "visible" ||
    thread.pluginHome ||
    project?.deletedAt !== null ||
    thread.ownerUserId !== readableThreadScope(db, principal).ownerUserId ||
    !resourceAccessAllowed(db, {
      principal,
      kind: "thread",
      id: threadId,
      action: "view",
    })
  )
    return null;

  const path =
    (project.kind === "personal"
      ? ""
      : "/projects/" + encodeURIComponent(projectId)) +
    "/threads/" +
    encodeURIComponent(threadId);

  if (content.kind === "excerpt") {
    const [row] = listStoredEventRows(db, {
      threadId,
      afterSequence: content.sequence - 1,
      beforeSequence: content.sequence + 1,
      types: ["system/manager/user_message", "item/completed"],
      limit: 1,
    });

    if (
      !row ||
      row.sequence !== content.sequence ||
      row.id !== content.eventId ||
      row.parentToolCallId !== null
    )
      return null;
    const event = parseStoredEvent(row);

    const body =
      event.type === "system/manager/user_message"
        ? event.text
        : event.type === "item/completed" && event.item.type === "agentMessage"
          ? event.item.text
          : null;

    if (!body) return null;
    const { text } = redactThreadHistory(db, threadId, { text: body });

    if (!access.current(selection, sessionId)) return null;

    return {
      kind: "excerpt" as const,
      threadId,
      path: path + "#msg=" + String(row.sequence),
      sequence: row.sequence,
      text: text.slice(0, 320),
      observedAt: row.createdAt,
    };
  }

  const questions = listThreadQuestions(
    db,
    threadId,
    false,
    principal.userId,
  ).map(({ id, revision, updatedAt }) => ({ id, revision, updatedAt, path }));

  const callbacks = listThreadCallbacks(db, threadId, principal.userId).map(
    ({ id, createdAt }) => ({ id, createdAt }),
  );

  const waits = listOpenWaits(db, [threadId])
    .filter(
      (wait) =>
        (wait.status === "live" || wait.status === "evaluating") &&
        !callbacks.some((callback) => callback.id === wait.id) &&
        !questions.some((question) => question.id === wait.questionId),
    )
    .map(({ id, generation, updatedAt }) => ({ id, generation, updatedAt }));

  if (!access.current(selection, sessionId)) return null;

  return {
    kind: "metadata" as const,
    threadId,
    path,
    status: thread.status,
    updatedAt: thread.updatedAt,
    questions,
    callbacks,
    waits,
  };
}
