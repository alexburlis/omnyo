import { createContext, useContext } from "react";
import type { TimelineRow } from "@omnyo/server-contract";
import type {
  ThreadTimelineLinkHandler,
  ThreadTimelineLocalFileLinkHandler,
  ThreadTimelineOpenPluginPanelHandler,
} from "@/components/thread/timeline";

export interface DecisionTimelineContextValue {
  timelineRows: readonly TimelineRow[];
  projectId?: string;
  workspaceRootPath?: string;
  onOpenLink?: ThreadTimelineLinkHandler;
  onOpenLocalFileLink?: ThreadTimelineLocalFileLinkHandler;
  onOpenPluginPanel?: ThreadTimelineOpenPluginPanelHandler;
}

const DecisionTimelineContext =
  createContext<DecisionTimelineContextValue | null>(null);

export const DecisionTimelineProvider = DecisionTimelineContext.Provider;

export function useDecisionTimeline(): DecisionTimelineContextValue | null {
  return useContext(DecisionTimelineContext);
}
