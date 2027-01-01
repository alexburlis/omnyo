import path from "node:path";
import { and, eq } from "drizzle-orm";
import {
  getEnvironment,
  getProjectSourceByHost,
  getLatestCompletedThreadContextClearSequence,
  listTodoSnapshotEventRowsForThread,
  listStoredEventRows,
  threadIdleMoves,
  type DbConnection,
} from "@omnyo/db";
import { isUserQuestionInteractionLifecycle, type Thread } from "@omnyo/domain";
import { parseStoredEvent } from "./thread-data.js";
import { redactThreadHistory } from "./thread-history-redaction.js";

function relativeDirectory(root: string | null, cwd: string) {
  if (!root) return null;
  const syntax = /^[a-z]:[\\/]|^\\\\/iu.test(root) ? path.win32 : path.posix;

  if (!syntax.isAbsolute(root) || !syntax.isAbsolute(cwd)) return null;
  const relative = syntax.relative(root, cwd);

  if (
    syntax.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(".." + syntax.sep)
  )
    return null;

  return relative.split(syntax.sep).join("/") || ".";
}

function recentContext(
  db: DbConnection,
  threadId: string,
  root: string | null,
  cleared: number,
  maxSeq: number,
) {
  const decisions: { seq: number; question: string; choices: string[] }[] = [];

  let recentGitActivity: {
    seq: number;
    relativeDirectory: string;
    branch: string | null;
    commit: string;
  } | null = null;

  const rows = listStoredEventRows(db, {
    threadId,
    types: [
      "system/git-activity",
      "system/interaction/lifecycle",
      "system/userQuestion/lifecycle",
    ],
    afterSequence: cleared,
    beforeSequence: maxSeq + 1,
    order: "desc",
    limit: 32,
  });

  for (const row of rows) {
    if (row.parentToolCallId) continue;
    const event = parseStoredEvent(row);

    if (event.type === "system/git-activity" && !recentGitActivity) {
      const directory = relativeDirectory(root, event.workspacePath);

      const commit = event.activity.commits.reduce<
        (typeof event.activity.commits)[number] | undefined
      >(
        (latest, item) =>
          !latest || item.committedAt > latest.committedAt ? item : latest,
        undefined,
      );

      if (directory && commit)
        recentGitActivity = {
          seq: row.sequence,
          relativeDirectory: directory,
          branch: commit.branch,
          commit: commit.sha,
        };
    }

    const question =
      event.type === "system/userQuestion/lifecycle"
        ? event
        : event.type === "system/interaction/lifecycle" &&
            isUserQuestionInteractionLifecycle(event.interaction)
          ? event.interaction
          : null;

    if (question?.status !== "resolved" || !question.resolution) continue;

    for (const q of question.payload.questions) {
      const answer = question.resolution.answers[q.id];

      const choices = q.options
        ?.filter((option) => answer?.selected.includes(option.value))
        .map((option) => option.label);

      if (choices?.length)
        decisions.push({ seq: row.sequence, question: q.prompt, choices });
    }
  }

  return { recentGitActivity, decisions: decisions.reverse() };
}

export function moveContext(
  db: DbConnection,
  thread: Thread,
  maxSeq: number,
  messages: readonly { role: string; seq: number }[],
  purpose: "idle" | "queued",
) {
  let originId = thread.environmentId;

  if (purpose === "idle") {
    // INVARIANT: First send reconstructs history after the destination has replaced the source.
    const move = db
      .select({ request: threadIdleMoves.request })
      .from(threadIdleMoves)
      .where(
        and(
          eq(threadIdleMoves.threadId, thread.id),
          eq(threadIdleMoves.sequence, maxSeq),
          eq(threadIdleMoves.status, "moved"),
        ),
      )
      .get();

    if (move) originId = JSON.parse(move.request)[0];
  }

  const source = originId ? getEnvironment(db, originId) : null;

  if (!source || source.projectId !== thread.projectId) return null;

  const registered = getProjectSourceByHost(
    db,
    thread.projectId,
    source.hostId,
  );

  const [snapshot] = listTodoSnapshotEventRowsForThread(db, {
    threadId: thread.id,
    beforeSequence: maxSeq + 1,
  });

  const cleared =
    getLatestCompletedThreadContextClearSequence(db, {
      threadId: thread.id,
      atOrBeforeSequence: maxSeq,
    }) ?? 0;

  const event =
    snapshot && snapshot.sequence > cleared ? parseStoredEvent(snapshot) : null;

  const steps =
    event?.type === "turn/plan/updated"
      ? event.plan
      : event?.type === "item/completed" && event.item.type === "planSteps"
        ? event.item.steps
        : [];

  return redactThreadHistory(db, thread.id, {
    version: 1,
    origin: {
      projectId: thread.projectId,
      hostId: source.hostId,
      environmentId: source.id,
      sourceId: registered?.path === source.path ? registered?.id : null,
      workspace: source.isGitRepo ? "git" : "folder",
      branch: source.isGitRepo ? source.branchName : null,
    },
    ...recentContext(db, thread.id, source.path, cleared, maxSeq),
    task: {
      throughSeq: maxSeq,
      priorStatus: thread.status,
      plan: steps.map(({ step, status }) => ({ step, status })),
      userMessageSeqs: messages
        .filter((row) => row.role === "user")
        .map((row) => row.seq),
    },
  });
}
