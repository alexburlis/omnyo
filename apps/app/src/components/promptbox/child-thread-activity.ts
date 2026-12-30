import type {
  ThreadListEntry,
  ThreadRuntimeDisplayStatus,
} from "@omnyo/domain";
import type { ChildThreadPendingAttentionSource } from "@/hooks/queries/child-thread-pending-interactions";
import { getThreadRoutePath } from "@/lib/route-paths";
import { getThreadDisplayTitle } from "@/lib/thread-title";

export interface ComposerChildThread extends ChildThreadPendingAttentionSource {
  displayStatus: ThreadRuntimeDisplayStatus;
  progress?: string;
  paused?: "Blocked" | "Waiting";
  resumes?: boolean;
}

export function selectComposerChildThreads(
  threads: readonly ThreadListEntry[],
  parent?: ThreadListEntry["work"],
): ComposerChildThread[] {
  return threads
    .filter(
      ({
        originKind,
        runtime,
        hasPendingInteraction,
        work,
        visibility,
        archivedAt,
        deletedAt,
        shelvedAt,
      }) =>
        visibility === "visible" &&
        archivedAt == null &&
        deletedAt == null &&
        shelvedAt == null &&
        originKind === null &&
        (hasPendingInteraction ||
          (work &&
            [
              "working",
              "waiting",
              "blocked",
              "failed",
              "needs-you",
              "external",
            ].includes(work.primary.label)) ||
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
      hasPendingInteraction:
        entry.hasPendingInteraction ||
        entry.work?.primary.label === "needs-you",
      progress:
        entry.work?.activity[0]?.label ?? entry.work?.primary.reason.text,
      paused:
        entry.work?.primary.label === "failed" ||
        entry.work?.primary.label === "blocked"
          ? ("Blocked" as const)
          : entry.work?.primary.label === "waiting" ||
              entry.work?.primary.label === "external"
            ? ("Waiting" as const)
            : undefined,
      resumes: parent?.waits.some(
        (wait) =>
          wait.actor.kind === "thread" &&
          wait.actor.id === entry.id &&
          !wait.reason.startsWith("Resume this chat manually"),
      ),
      displayStatus: entry.runtime.displayStatus,
    }))
    .sort(
      (a, b) =>
        Number(b.hasPendingInteraction) - Number(a.hasPendingInteraction),
    );
}
