import {
  experimental_useThreadWork,
  experimental_useSidebarThreads,
  useComposer,
} from "@omnyo/plugin-sdk/app";
import { useInboxStates } from "./inbox-views";
import { ArchiveRow } from "./companion";
import { useReadiness } from "./readiness";
import { hasActionableWorkBanner, StatusBanner } from "./status-banner";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";

function ReadinessBadge({ threadId, compact }: { threadId: string; compact: boolean }) {
  const readiness = useReadiness(threadId);
  const work = experimental_useThreadWork(threadId);
  const serverView = useInboxStates().get(threadId);
  const { threads } = experimental_useSidebarThreads();
  const thread = threads.find((entry) => entry.id === threadId);

  const showBanner = work !== null && hasActionableWorkBanner(work);

  const showArchive =
    !compact &&
    readiness === "ready" &&
    thread !== undefined &&
    !thread.isArchived &&
    serverView?.archiveReady !== false;

  if (!showBanner && !showArchive) return null;

  return (
    <>
      {showBanner ? (
        <StatusBanner threadId={threadId} work={work} compact={compact} className="mb-2 w-full" />
      ) : null}
      {showArchive ? (
        <ArchiveRow
          thread={thread}
          className="mb-2 w-full"
          summary={work?.assessment.recap ?? serverView?.recap ?? undefined}
          reason={work?.primary.label === "ready-to-archive" ? work.primary.reason.text : undefined}
        />
      ) : null}
    </>
  );
}

export function ComposerReadiness() {
  const composer = useComposer();
  const compact = useIsCompactViewport();

  return composer.scope.kind === "thread" ? (
    <ReadinessBadge
      key={composer.scope.threadId}
      threadId={composer.scope.threadId}
      compact={compact}
    />
  ) : null;
}
