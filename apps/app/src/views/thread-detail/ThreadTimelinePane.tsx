import type { ReactNode } from "react";
import type { ThreadTimelineUnreadDividerPlacement } from "@/components/thread/timeline";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import { EmbeddedThreadChat } from "@/components/thread/embedded-chat";
import type { ThreadTimelineSurfaceProps } from "@/components/thread/timeline/ThreadTimelineSurface";
import { ThreadTableOfContents } from "@/components/thread/toc/ThreadTableOfContents";
import { useTimelineScrollViewState } from "@/components/thread/timeline/useTimelineScrollViewState";
import type { LoadOlderTimelineRowsHandler } from "@/components/thread/timeline/useThreadTimelineController";

interface ThreadTimelinePaneProps extends ThreadTimelineSurfaceProps {
  canSpawnChild: boolean;
  footer: ReactNode;
  topOverlay?: ReactNode;
  hasOlderTimelineRows: boolean;
  isLoadingOlderTimelineRows: boolean;
  isStopping: boolean;
  onLoadOlderRows: LoadOlderTimelineRowsHandler;
  resolveMentionLink: PromptMentionLinkResolver;
  stoppingAnchorAt: number;
  takeover?: ReactNode;
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null;
  unreadSince?: number | null;
}

export function ThreadTimelinePane({
  footer,
  topOverlay,
  takeover,
  unreadSince = null,
  ...surface
}: ThreadTimelinePaneProps) {
  const viewState = useTimelineScrollViewState(surface.threadId, {
    unreadSince,
    rows: surface.timelineRows,
    pending:
      surface.isThreadTimelinePending || Boolean(surface.isCatchingUpTimeline),
  });

  return (
    <EmbeddedThreadChat
      variant="hosted-footer"
      footer={footer}
      topOverlay={topOverlay}
      takeover={takeover}
      scrollOverlay={
        <ThreadTableOfContents
          contextBoundarySeq={surface.contextBoundarySeq}
          threadId={surface.threadId}
          timelineRows={surface.timelineRows}
          hasOlderTimelineRows={surface.hasOlderTimelineRows}
          loadOlderTimelineRows={surface.onLoadOlderRows}
        />
      }
      surface={surface}
      viewState={viewState}
    />
  );
}
