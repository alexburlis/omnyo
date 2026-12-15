import { AsyncLocalStorage } from "node:async_hooks";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type { WorkActor } from "../access";

type Database = ReturnType<PluginApi["storage"]["database"]>;

export const workActors = new AsyncLocalStorage<WorkActor>();

export function installWorkAccess(
  db: Database,
  visible?: (id: string) => boolean,
) {
  const privateAttempt = db.prepare<[string]>(
    "SELECT 1 FROM task_bot_attempts WHERE thread_id=?",
  );

  const canShare = (id: string) =>
    !privateAttempt.get(id) && (!visible || visible(id));

  db.function("work_thread_visible", (id: unknown) =>
    Number(
      id === null || (typeof id === "string" && (!visible || visible(id))),
    ),
  );
  db.function("work_machine", () => {
    const actor = workActors.getStore();

    return Number(
      actor?.via === "agent" || actor?.via === "cli" || !!actor?.threadId,
    );
  });

  const share = (column: string) =>
    `work_thread_visible(${column}) AND NOT EXISTS (SELECT 1 FROM task_bot_attempts a WHERE a.thread_id=${column})`;

  db.exec(`
 CREATE TEMP VIEW IF NOT EXISTS shared_work_threads AS SELECT * FROM task_threads WHERE ${share("task_threads.thread_id")};
 CREATE TEMP VIEW IF NOT EXISTS shared_work_comments AS SELECT rowid AS rowid,* FROM comments WHERE ${share("comments.thread_id")};
 CREATE TEMP VIEW IF NOT EXISTS shared_work_prs AS SELECT * FROM task_pull_requests WHERE ${share("task_pull_requests.thread_id")};
 CREATE TEMP VIEW IF NOT EXISTS shared_work_files AS SELECT * FROM attachments WHERE comment_id IS NULL OR comment_id IN (SELECT id FROM shared_work_comments);
 `);

  for (const table of ["task_threads", "comments", "task_pull_requests"]) {
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS guard_${table}_thread BEFORE INSERT ON ${table}
 WHEN NOT (${share("NEW.thread_id")}) BEGIN SELECT RAISE(ABORT,'This chat is unavailable to Work.'); END;`);
  }

  for (const [table, column] of [
    ["tasks", "id"],
    ["comments", "task_id"],
    ["attachments", "task_id"],
    ["task_threads", "task_id"],
    ["task_pull_requests", "task_id"],
    ["task_labels", "task_id"],
  ]) {
    for (const action of ["INSERT", "UPDATE", "DELETE"]) {
      const row = action === "INSERT" ? "NEW" : "OLD";

      const task =
        table === "attachments"
          ? `coalesce(${row}.task_id,(SELECT task_id FROM comments WHERE id=${row}.comment_id))`
          : `${row}.${column}`;

      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS protect_${table}_${action} BEFORE ${action} ON ${table}
 WHEN work_machine() AND EXISTS(SELECT 1 FROM task_bot_assignments WHERE task_id=${task})
 BEGIN SELECT RAISE(ABORT,'This action needs a verified Work attempt or an app edit.'); END;`);
    }
  }

  return {
    canShare,
    requireAttachmentEdit(taskId: string) {
      if (
        db
          .prepare(
            "SELECT 1 FROM task_bot_assignments WHERE task_id=? AND work_machine()",
          )
          .get(taskId)
      )
        throw new Error(
          "This action needs a verified Work attempt or an app edit.",
        );
    },
    requireOrdinary(taskId: string) {
      if (
        db
          .prepare(
            "SELECT 1 FROM task_bot_assignments WHERE task_id=? AND (profile_id IS NOT NULL OR pending IS NOT NULL)",
          )
          .get(taskId)
      )
        throw new Error(
          "Take over this assignment before starting another chat.",
        );
    },
  };
}
