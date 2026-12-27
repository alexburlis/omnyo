import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";

export function canShowChatNotification(thread: PluginSidebarThread): boolean {
  if (
    thread.isArchived ||
    thread.isHidden ||
    thread.parentThreadId !== null ||
    thread.lifecycleOwnerThreadId !== null
  )
    return false;
  const attention = thread.experimental_attention?.kind;

  if (
    thread.hasPendingInteraction ||
    attention === "required-answer" ||
    attention === "optional-input"
  )
    return true;

  if (
    (thread.status !== "idle" && thread.status !== "error") ||
    (thread.runtimeStatus !== "idle" && thread.runtimeStatus !== "error") ||
    thread.queuedWork === "waiting" ||
    Object.values(thread.activity).some((count) => count > 0)
  )
    return false;

  if (
    thread.status === "error" ||
    thread.queuedWork === "failed" ||
    attention === "dependency-failed"
  )
    return true;

  return attention !== "callback-waiting";
}
