import { useMemo } from "react";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { ThreadCommentsPanel } from "@/components/sharing/ThreadCommentsPanel";
import { useThreadComments } from "@/lib/sharing";
import { useTeamMe } from "@/lib/team";
import { usePluginSlots } from "@/lib/plugin-slots";
import { useThreads } from "@/hooks/queries/thread-queries";
import {
  ThreadMetadataContent,
  hasAnyThreadMetadata,
  type ThreadMetadataContentProps,
} from "@/components/secondary-panel/ThreadMetadataContent";
import { ThreadMetadataLoadingSkeleton } from "@/components/secondary-panel/ThreadMetadataCard";
import { ThreadGitProvider, type useThreadGit } from "./ThreadGitContext";
import {
  ThreadInspectorProvider,
  type useThreadInspector,
} from "./thread-inspector-context";

type InspectorTab = "details" | "comments";

export interface ThreadDetailInspectorProps {
  metadata: ThreadMetadataContentProps;
  git: ReturnType<typeof useThreadGit>;
  inspector: ReturnType<typeof useThreadInspector>;
  threadId: string;
  isMetadataLoading: boolean;
  isSecondaryPanelOpen: boolean;
  isInfoTab: boolean;
  activeInspectorSubTab: InspectorTab | undefined;
  localSubTab: InspectorTab;
  setLocalSubTab: (tab: InspectorTab) => void;
  onActiveInspectorSubTabChange: ((tab: InspectorTab) => void) | undefined;
  commentFocusRequestCount: number;
}

export function ThreadDetailInspectorBody({
  metadata,
  git,
  inspector,
  threadId,
  isMetadataLoading,
  isSecondaryPanelOpen,
  isInfoTab,
  activeInspectorSubTab,
  localSubTab,
  setLocalSubTab,
  onActiveInspectorSubTabChange,
  commentFocusRequestCount,
}: ThreadDetailInspectorProps) {
  const hasInfoSections = usePluginSlots().threadInfoSections.length > 0;
  const teamMe = useTeamMe().data;
  const hasTeam = Boolean(teamMe?.hasTeam);

  const commentsQuery = useThreadComments(threadId, {
    enabled: hasTeam && isSecondaryPanelOpen,
  });

  const activeCommentCount = useMemo(
    () =>
      (commentsQuery.data?.comments ?? []).filter(
        (comment) => comment.deletedAt === null,
      ).length,
    [commentsQuery.data?.comments],
  );

  const showCommentsTab = hasTeam || activeCommentCount > 0;

  const effectiveSubTab = showCommentsTab
    ? (activeInspectorSubTab ?? localSubTab)
    : "details";

  const forksQuery = useThreads(
    {
      projectId: metadata.thread.projectId,
      sourceThreadId: metadata.thread.id,
      originKind: "fork",
      archived: false,
    },
    {
      enabled: isSecondaryPanelOpen && isInfoTab,
    },
  );

  const hasForks = (forksQuery.data?.length ?? 0) > 0;

  const threadGitValue = useMemo(() => ({ git, mergeBase: null }), [git]);

  const detailsView =
    hasAnyThreadMetadata(metadata, hasForks) || hasInfoSections ? (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ThreadGitProvider value={threadGitValue}>
          <ThreadInspectorProvider value={inspector}>
            <ThreadMetadataContent {...metadata} />
          </ThreadInspectorProvider>
        </ThreadGitProvider>
      </div>
    ) : isMetadataLoading ? (
      <ThreadMetadataLoadingSkeleton />
    ) : (
      <div className="px-4 pt-1 text-sm text-muted-foreground">
        No thread details available.
      </div>
    );

  if (!showCommentsTab) {
    return detailsView;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-border-hairline px-3 py-2">
        <SegmentedControl
          ariaLabel="Thread panel view"
          size="sm"
          fullWidth
          value={effectiveSubTab}
          onValueChange={(nextTab) => {
            setLocalSubTab(nextTab);
            onActiveInspectorSubTabChange?.(nextTab);
          }}
          options={[
            { value: "details", label: "Details" },
            {
              value: "comments",
              label:
                activeCommentCount > 0
                  ? `Comments (${activeCommentCount})`
                  : "Comments",
            },
          ]}
        />
      </div>
      {effectiveSubTab === "comments" ? (
        <ThreadCommentsPanel
          threadId={threadId}
          focusRequestCount={commentFocusRequestCount}
        />
      ) : (
        detailsView
      )}
    </div>
  );
}
