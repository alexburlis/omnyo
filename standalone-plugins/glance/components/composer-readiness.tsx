import { useComposer } from "@omnyo/plugin-sdk/app";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ArchiveRow } from "./companion";
import { useThreadReadiness } from "./readiness";
import { StatusBanner } from "./status-banner";

function ReadinessBadge({ threadId }: { threadId: string }) {
  const { thread, work, overview } = useThreadReadiness(threadId);
  const compact = useIsCompactViewport();

  return (
    <>
      <StatusBanner threadId={threadId} work={work} surface="composer" />
      {!compact && thread && overview ? <ArchiveRow thread={thread} overview={overview} /> : null}
    </>
  );
}

export function ComposerReadiness() {
  const composer = useComposer();

  return composer.scope.kind === "thread" ? (
    <ReadinessBadge key={composer.scope.threadId} threadId={composer.scope.threadId} />
  ) : null;
}
