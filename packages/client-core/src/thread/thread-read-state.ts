import type { Thread } from "@omnyo/domain";

export type ThreadReadState = Pick<Thread, "lastReadAt" | "latestAttentionAt">;

type ThreadReadToggleAction = "mark_read" | "mark_unread";

export function isThreadRead(thread: ThreadReadState): boolean {
  return (thread.lastReadAt ?? 0) >= thread.latestAttentionAt;
}

export function getThreadReadToggleAction(
  thread: ThreadReadState,
): ThreadReadToggleAction {
  return isThreadRead(thread) ? "mark_unread" : "mark_read";
}
