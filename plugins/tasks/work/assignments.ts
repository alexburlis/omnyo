import type {
  WorkAssignmentCore,
  WorkAttemptBinding,
  WorkTransfer,
} from "@omnyo/plugin-sdk";
import type { TasksApiStore } from "../api";
import type { WorkResult } from "../shared/publication";

interface Assignment {
  generation: number;
  profile_id: string | null;
  profile_revision: string | null;
  profile_workspace: string | null;
  responsible_user_id: string | null;
  profile_name: string | null;
  proposal: string | null;
  proposal_id: string | null;
  responsible_name: string | null;
  reference: string;
  app_project: string;
  pending: string | null;
  phase: "reserved" | "committed" | null;
}

export function assignment(store: TasksApiStore, taskId: string) {
  return store.database
    .prepare<[string], Assignment>(
      "SELECT * FROM task_bot_assignments WHERE task_id=?",
    )
    .get(taskId);
}

export function currentAttempt(
  store: TasksApiStore,
  b: WorkAttemptBinding,
  phase: "bind" | "effect" = "effect",
) {
  return !!store.database
    .prepare<
      [string, number, string, string, string],
      { ok: number }
    >(`SELECT 1 ok FROM task_bot_assignments a
 JOIN task_bot_attempts b ON b.task_id=a.task_id AND b.generation=a.generation
 JOIN tasks t ON t.id=a.task_id JOIN projects p ON t.project_id=p.id
 WHERE a.task_id=? AND a.generation=? AND b.thread_id=? AND b.attempt_id=?
 AND a.profile_id IS NOT NULL AND a.pending IS NULL AND a.app_project=p.linked_app_project_id
 AND (b.state='active' OR (b.state='binding' AND ?='bind'))`)
    .get(b.taskId, b.generation, b.threadId, b.attemptId, phase);
}

export function bindPrivateAttempt(
  store: TasksApiStore,
  core: WorkAssignmentCore,
  binding: WorkAttemptBinding,
  details: {
    profileId: string;
    intent: string;
    submission: string;
    destination: string;
  },
) {
  const { threadId, attemptId, taskId, generation } = binding;
  const db = store.database;
  store.transaction(() => {
    const owner = assignment(store, taskId);

    if (
      !owner ||
      owner.pending ||
      owner.generation !== generation ||
      owner.profile_id !== details.profileId ||
      db
        .prepare(
          "SELECT 1 FROM task_threads WHERE thread_id=? UNION SELECT 1 FROM comments WHERE thread_id=? UNION SELECT 1 FROM task_pull_requests WHERE thread_id=?",
        )
        .get(threadId, threadId, threadId)
    )
      throw new Error("The private attempt cannot join this Work assignment.");
    db.prepare(`INSERT INTO task_bot_attempts(attempt_id,task_id,generation,thread_id,intent,submission,destination,state)
 VALUES(?,?,?,?,?,?,?,'binding') ON CONFLICT(attempt_id) DO NOTHING`).run(
      attemptId,
      taskId,
      generation,
      threadId,
      details.intent,
      details.submission,
      details.destination,
    );

    if (
      !currentAttempt(store, binding, "bind") ||
      !db
        .prepare(
          "SELECT 1 FROM task_bot_attempts WHERE attempt_id=? AND intent=? AND submission=? AND destination=?",
        )
        .get(attemptId, details.intent, details.submission, details.destination)
    )
      throw new Error("The attempt receipt does not match.");
  });
  core.bindAttempt(binding);
  db.prepare(
    "UPDATE task_bot_attempts SET state='active' WHERE attempt_id=? AND state='binding'",
  ).run(attemptId);
}

export function settlePrivateAttempt(
  store: TasksApiStore,
  core: WorkAssignmentCore,
  binding: WorkAttemptBinding,
) {
  store.transaction(() => {
    core.assertAttempt(binding);

    if (!currentAttempt(store, binding))
      throw new Error("The Work attempt is no longer active.");
    requireWrite(
      store.database
        .prepare(
          "UPDATE task_bot_attempts SET state='settled' WHERE attempt_id=? AND state='active'",
        )
        .run(binding.attemptId),
    );
  });
}

export function inspectAssignment(
  store: TasksApiStore,
  core: WorkAssignmentCore,
  taskId: string,
  generation: number,
) {
  const status = core.inspect(taskId, generation);

  const attempts = store.database
    .prepare<[string, number], { attempt_id: string; state: string }>(
      "SELECT attempt_id,state FROM task_bot_attempts WHERE task_id=? AND generation=?",
    )
    .all(taskId, generation);

  const uncertain =
    status.uncertain ||
    attempts.some(
      (a) =>
        a.state === "held" ||
        a.state === "binding" ||
        !status.attempts.includes(a.attempt_id),
    ) ||
    status.attempts.some((id) => !attempts.some((a) => a.attempt_id === id));

  return { ...status, uncertain };
}

export function reviewBlockers(
  store: TasksApiStore,
  core: WorkAssignmentCore,
  taskId: string,
  canOpen?: (threadId: string) => boolean,
) {
  const row = assignment(store, taskId);

  const items: {
    kind: "worker" | "wait" | "approval" | "draft" | "question";
    label: string;
    threadId: string | null;
  }[] = [];

  const holds = core.reviewHolds?.(taskId);

  if (!holds)
    items.push({
      kind: "wait",
      label: "Reconnect Work to verify outstanding decisions.",
      threadId: null,
    });

  const labels = {
    approval: "Review the pending approval.",
    wait: "Resolve the outstanding wait.",
    question: "Answer the worker’s outstanding questions.",
  };

  for (const { kind, threadId } of holds ?? [])
    items.push({
      kind,
      label: labels[kind],
      threadId: canOpen?.(threadId) ? threadId : null,
    });

  const draft = store.database
    .prepare(`SELECT 1 FROM work_reviews WHERE result IS NULL AND expires>?
    AND json_extract(intent,'$.intent.action.kind')='followup'
    AND json_extract(intent,'$.intent.action.taskId')=? LIMIT 1`)
    .get(Date.now(), taskId);

  if (draft)
    items.push({
      kind: "draft",
      label: "Review the private follow-up draft in Work.",
      threadId: null,
    });

  if (!row || row.pending)
    items.push({
      kind: "wait",
      label: "Review the pending assignment in Work.",
      threadId: null,
    });
  else if (row.profile_id) {
    const status = inspectAssignment(store, core, taskId, row.generation);

    if (status.uncertain)
      items.push({
        kind: "wait",
        label: "Verify the outstanding assignment receipts.",
        threadId: null,
      });

    if (status.running)
      items.push({
        kind: "worker",
        label: "Wait for the current worker to finish.",
        threadId: null,
      });
  }

  return items;
}

function requireWrite(result: { changes: number }) {
  if (result.changes !== 1)
    throw new Error("Assignment conflict. Review the pending transfer.");
}

export function reserveTransfer(
  store: TasksApiStore,
  core: WorkAssignmentCore,
  transfer: WorkTransfer,
  validate: () => void,
) {
  const { taskId, generation, transferId } = transfer;
  core.reserve(transfer, () =>
    store.transaction(() => {
      validate();
      requireWrite(
        store.database
          .prepare(
            "UPDATE task_bot_assignments SET pending=?, phase='reserved' WHERE task_id=? AND generation=? AND pending IS NULL",
          )
          .run(transferId, taskId, generation),
      );
      requireWrite(
        store.database
          .prepare(
            "UPDATE work_reviews SET task_id=? WHERE request=? AND task_id IS NULL",
          )
          .run(taskId, transferId),
      );
    }),
  );
}

export function finishTransfer(
  store: TasksApiStore,
  core: WorkAssignmentCore,
  transfer: WorkTransfer,
  next:
    | { profileId: string; name: string; revision: string; workspaceId: string }
    | { userId: string; name: string },
  record: () => WorkResult,
) {
  const { taskId, generation, transferId } = transfer;
  const held = assignment(store, taskId);

  if (!held || held.pending !== transferId)
    throw new Error("Review the current transfer before continuing.");

  if (held.phase === "reserved") {
    core.fenceGeneration(transfer);
    store.transaction(() => {
      requireWrite(
        store.database
          .prepare(`UPDATE task_bot_assignments SET profile_id=?,profile_name=?,profile_revision=?,profile_workspace=?,responsible_user_id=?,responsible_name=?,generation=generation+1,phase='committed'
 WHERE task_id=? AND generation=? AND pending=? AND phase='reserved'`)
          .run(
            "profileId" in next ? next.profileId : null,
            "profileId" in next ? next.name : null,
            "profileId" in next ? next.revision : null,
            "profileId" in next ? next.workspaceId : null,
            "userId" in next ? next.userId : null,
            "userId" in next ? next.name : null,
            taskId,
            generation,
            transferId,
          ),
      );
    });
  }

  core.activateGeneration(transfer);

  return store.transaction(() => {
    requireWrite(
      store.database
        .prepare(
          "UPDATE task_bot_assignments SET pending=NULL,phase=NULL WHERE task_id=? AND generation=? AND pending=? AND phase='committed'",
        )
        .run(taskId, generation + 1, transferId),
    );

    return record();
  });
}
