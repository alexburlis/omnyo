import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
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

type BannerRow = { threadId: string };

export const ChildThreadBannerContext = createContext<Dispatch<
  SetStateAction<BannerRow[]>
> | null>(null);

/**
 * Unmounting a banner releases just its row, even when another mounted
 * row represents the same child.
 */
export function ChildThreadStatus({ threadId }: BannerRow) {
  const setRows = useContext(ChildThreadBannerContext);

  useLayoutEffect(() => {
    if (!setRows) return;
    const row = { threadId };
    setRows((rows) => [...rows, row]);

    return () => setRows((rows) => rows.filter((entry) => entry !== row));
  }, [setRows, threadId]);

  return null;
}

export function useComposerChildThreads(
  threads: readonly ComposerChildThread[],
) {
  const [rows, setBannerRows] = useState<BannerRow[]>([]);

  const childThreads = useMemo(() => {
    if (!rows.length) return threads;
    const shown = new Set(rows.map((row) => row.threadId));

    return threads.filter((child) => !shown.has(child.id));
  }, [rows, threads]);

  return { childThreads, setBannerRows };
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
