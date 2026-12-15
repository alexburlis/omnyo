import type { PluginApi } from "@omnyo/plugin-sdk";
import type { TasksStore } from "../db";
import { errorMessage } from "../shared/errors";
import { isSideChatShapedThread } from "../shared/side-chat";

interface DeliverCommentInput {
  taskId: string;
  commentId: string;
  body: string;
  authorName: string;
}

function steerPrompt(
  taskKey: string,
  authorName: string,
  body: string,
): string {
  return (
    `New comment on task ${taskKey} from ${authorName}: ${body}\n\n` +
    "Treat this as updated context for your work on this task; " +
    `reply via omnyo tasks comment ${taskKey} when relevant.`
  );
}

export async function deliverCommentToLatestAgent(
  api: PluginApi,
  store: TasksStore,
  input: DeliverCommentInput,
): Promise<number> {
  const task = store.getTask(input.taskId);

  if (!task) throw new Error(`Task not found: ${input.taskId}`);

  const latestReply = store.getLatestAgentComment(
    input.taskId,
    input.commentId,
  );

  if (!latestReply || latestReply.threadId === null) return 0;

  const threadId = latestReply.threadId;
  const prompt = steerPrompt(task.key, input.authorName, input.body);

  try {
    const thread = await api.sdk.threads.get({ threadId });

    if (isSideChatShapedThread(thread)) return 0;

    try {
      const providers = await api.sdk.providers.list();

      const provider = providers.find(
        (candidate) => candidate.id === thread.providerId,
      );

      if (provider?.capabilities.interactiveOnly === true) return 0;
    } catch {}

    if (!store.canShare(threadId)) return 0;
    await api.sdk.threads.send({
      threadId,
      input: [{ type: "text", text: prompt, mentions: [] }],
      mode: "steer-if-active",
    });

    return 1;
  } catch (error) {
    api.log.warn(
      `failed to deliver comment ${input.commentId} to thread ${threadId}: ${errorMessage(error)}`,
    );

    return 0;
  }
}
