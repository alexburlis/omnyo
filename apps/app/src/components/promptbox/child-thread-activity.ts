import type {
  ThreadListEntry,
  ThreadRuntimeDisplayStatus,
} from "@omnyo/domain";
import type { ChildThreadPendingAttentionSource } from "@/hooks/queries/child-thread-pending-interactions";
import { getThreadRoutePath } from "@/lib/route-paths";
import { getThreadDisplayTitle } from "@/lib/thread-title";

export interface ComposerChildThread extends ChildThreadPendingAttentionSource {
  displayStatus: ThreadRuntimeDisplayStatus;
}

export function selectComposerChildThreads(
  threads: readonly ThreadListEntry[],
): ComposerChildThread[] {
  return threads
    .filter(
      ({ originKind, runtime, hasPendingInteraction }) =>
        originKind === null &&
        (hasPendingInteraction ||
          runtime.displayStatus === "active" ||
          runtime.displayStatus === "provisioning" ||
          runtime.displayStatus === "starting" ||
          runtime.displayStatus === "waiting-for-host"),
    )
    .map((entry) => ({
      id: entry.id,
      title: getThreadDisplayTitle(entry),
      href: getThreadRoutePath({
        projectId: entry.projectId,
        threadId: entry.id,
      }),
      hasPendingInteraction: entry.hasPendingInteraction,
      displayStatus: entry.runtime.displayStatus,
    }))
    .sort(
      (a, b) =>
        Number(b.hasPendingInteraction) - Number(a.hasPendingInteraction),
    );
}
