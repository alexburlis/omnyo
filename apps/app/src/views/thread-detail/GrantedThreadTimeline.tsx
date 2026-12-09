import { useThreadOpenProjection } from "@/hooks/cache-owners/thread-open-projection";
import { GrantedReadStatus } from "@/components/thread/GrantedReadStatus";
import { BottomAnchoredScrollBody } from "@/components/ui/bottom-anchored-scroll-body";
import { ThreadTimelineSurface } from "@/components/thread/timeline/ThreadTimelineSurface";
import { ThreadTimelineLoadingSkeleton } from "@/components/thread/timeline/ThreadTimelineLoadingSkeleton";
import { useTimelineScrollViewState } from "@/components/thread/timeline/useTimelineScrollViewState";
import { useThreadTimelineController } from "@/components/thread/timeline/useThreadTimelineController";
import type { ThreadRoutePathArgs } from "@/lib/route-paths";
import { usePaneContext } from "./PaneContext";
import { ThreadRouteLoadingSkeleton } from "./ThreadRouteLoadingSkeleton";

export function GrantedThreadTimeline({
  threadId,
  projectId,
  timelineEnabled,
}: ThreadRoutePathArgs & { timelineEnabled: boolean }) {
  const { isBoundedPane } = usePaneContext();
  const viewState = useTimelineScrollViewState(threadId);
  const projection = useThreadOpenProjection(threadId);

  const {
    timelineRows: liveRows,
    contextBoundarySeq,
    timelineLoading,
    hasPagedHistory,
    hasOlderTimelineRows,
    isLoadingOlderTimelineRows,
    loadOlderTimelineRows,
  } = useThreadTimelineController({ threadId, enabled: timelineEnabled });

  const timelineRows =
    liveRows.length > 0 ? liveRows : (projection?.rows ?? []);

  const partial = liveRows.length === 0 && projection !== null;

  return (
    <ThreadRouteLoadingSkeleton isBoundedPane={isBoundedPane}>
      <GrantedReadStatus />
      {partial && (
        <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
          Saved first screen. More history needs a connection.
        </p>
      )}
      {timelineRows.length > 0 ? (
        <BottomAnchoredScrollBody
          viewState={viewState}
          footer={null}
          maxWidthClassName="max-w-none"
          contentClassName="px-0"
        >
          <ThreadTimelineSurface
            hasPagedHistory={hasPagedHistory}
            hasOlderTimelineRows={!partial && hasOlderTimelineRows}
            isLoadingOlderTimelineRows={isLoadingOlderTimelineRows}
            onLoadOlderRows={partial ? undefined : loadOlderTimelineRows}
            activeThinking={null}
            contextBoundarySeq={contextBoundarySeq}
            isThreadTimelinePending={!partial && timelineLoading}
            timelineError={false}
            projectId={projectId}
            includePluginMessageActions={false}
            showOngoingIndicator={false}
            timelineRows={timelineRows}
            threadId={threadId}
            readOnly
            unreadDividerPlacement={null}
            workspaceRootPath={undefined}
          />
        </BottomAnchoredScrollBody>
      ) : partial ? (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          No messages in this saved copy.
        </p>
      ) : (
        <ThreadTimelineLoadingSkeleton />
      )}
    </ThreadRouteLoadingSkeleton>
  );
}
