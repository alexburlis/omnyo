import {
  experimental_useThreadWork,
  experimental_useSidebarThreads,
  useComposer,
} from "@omnyo/plugin-sdk/app";
import { useInboxStates } from "./inbox-views";
import { ArchiveRow } from "./companion";
import { archiveReadiness, useReadiness } from "./readiness";
import { StatusBanner } from "./status-banner";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";

function ReadinessBadge({ threadId, compact }: { threadId: string; compact: boolean }) {
  const readiness = useReadiness(threadId);
  const work = experimental_useThreadWork(threadId);
  const serverView = useInboxStates().get(threadId);
  const { threads } = experimental_useSidebarThreads();
  const thread = threads.find((entry) => entry.id === threadId);

  const showArchive =
    !compact &&
    archiveReadiness(readiness, work, serverView ?? null) === "ready" &&
    thread !== undefined &&
    !thread.isArchived;

  return (
    <>
      <StatusBanner threadId={threadId} work={work} surface="composer" />
      {showArchive ? (
        <ArchiveRow
          thread={thread}
          summary={work?.assessment.recap ?? serverView?.recap ?? undefined}
          reason={work?.primary.reason.text ?? serverView?.reason.text}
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
