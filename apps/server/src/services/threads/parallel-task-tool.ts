import {
  getPluginSettingsValues,
  isPrivateBotThread,
  type DbConnection,
} from "@omnyo/db";
import type { DynamicTool, Thread } from "@omnyo/domain";
import { z } from "zod";
import { isLoadedPluginActive } from "../plugins/plugin-agent-contributions.js";

export const TASK_OWNER = "omnyo-guide";

export function parallelTaskLimit(db: DbConnection, thread: Thread): number {
  if (
    thread.parentThreadId ||
    thread.lifecycleOwnerThreadId ||
    thread.pluginHome ||
    thread.quiet ||
    thread.shelvedAt !== null ||
    thread.visibility !== "visible" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.originPluginId ||
    !isLoadedPluginActive(TASK_OWNER) ||
    isPrivateBotThread(db, thread.id)
  )
    return 0;
  const { parallelTaskLimit: stored } = getPluginSettingsValues(db, TASK_OWNER);

  switch (stored) {
    case undefined:
    case '"3"':
      return 3;
    case '"2"':
      return 2;
    case '"1"':
      return 1;
    default:
      return 0;
  }
}

const task = z.strictObject({
  goal: z.string().trim().min(1).max(500),
  mode: z.enum(["inspect", "edit"]).optional(),
  context: z.string().trim().max(2000).optional(),
});

export const parallelInput = z.strictObject({
  action: z.enum(["start", "list", "steer", "stop"]).optional(),
  tasks: z.array(task).min(1).max(3).optional(),
  taskId: z.string().min(1).optional(),
  message: z.string().trim().min(1).max(4000).optional(),
});

export const PARALLEL_TASKS_TOOL: DynamicTool = {
  name: "parallel_tasks",
  description:
    "Use parallel_tasks for independent objectives when it saves time. Keep the main work here, steer existing tasks on follow-ups, and verify the combined result. Keep trivial or dependent steps together. Start with tasks (inspect only by default, edit in a separate Git worktree). Include relevant context and acceptance criteria. Results return automatically. List for IDs, steer with taskId and message, stop with taskId. Stay within the user's request.",
  inputSchema: z.toJSONSchema(parallelInput, { io: "input" }),
};
