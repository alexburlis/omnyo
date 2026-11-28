import type {
  ThreadListEntry,
  ThreadListIndicatorState,
} from "@omnyo/domain";

export {
  resolveThreadListIndicator,
  getThreadListIndicatorLabel,
  strongestThreadWorkSummary,
  type ThreadListIndicatorState,
  type ThreadListIndicatorKind,
} from "@omnyo/domain";

export function threadListIndicatorStateForThread(
  thread: Pick<ThreadListEntry, "work">,
  hasUnsubmittedDraft: boolean,
): ThreadListIndicatorState {
  return { work: thread.work ?? null, hasUnsubmittedDraft };
}
