import { buildReasoningPreviewSnippet } from "@omnyo/thread-view";
import { LiveDurationText } from "@/components/thread/timeline/LiveDurationText";
import { TimelineReasoningDetail } from "@/components/thread/timeline/TimelineReasoningDetail";
import { TimelineWorkingDot } from "@/components/thread/timeline/TimelineStatusIndicator";
import { WorkingTodoChecklist } from "@/components/thread/timeline/TimelineWorkingIndicator";
import type { ComposerActivity } from "../composer-activity";
import { useRegisterComposerStripItem } from "./composer-chrome-registry";
import { ComposerStripButton, ComposerStripRow } from "./ComposerStripRow";

export function ComposerLiveActivityRegistrar({
  activity,
  showWorkingTime,
  hasBackgroundActivity = false,
}: {
  activity: ComposerActivity | null;
  showWorkingTime: boolean;
  hasBackgroundActivity?: boolean;
}) {
  const todoItems = activity?.pendingTodos?.items ?? [];
  const hasTodos = todoItems.length > 0;

  const completedCount = todoItems.filter(
    (item) => item.status === "completed",
  ).length;

  const activeStepText =
    todoItems.find((item) => item.status === "in_progress")?.text ?? null;

  const thinkingSnippet = buildReasoningPreviewSnippet(
    activity?.thinkingDetails ?? undefined,
  );

  const hasDrawerContent =
    hasTodos ||
    Boolean(activity?.thinkingDetails) ||
    (activity !== null && activity.detail !== activity.label);

  const shouldRegisterStripItem =
    activity !== null &&
    !(activity.kind === "generic" && !hasTodos && !activity.thinkingDetails) &&
    !(hasBackgroundActivity && !hasTodos && !activity.thinkingDetails);

  const headline = activity
    ? hasTodos
      ? `${completedCount}/${todoItems.length} steps · ${thinkingSnippet ?? activeStepText ?? activity.label}`
      : (thinkingSnippet ?? activity.label)
    : "";

  const version = activity
    ? `${completedCount}/${todoItems.length}:${headline}:${activity.detail}:${activity.thinkingDetails ?? ""}:${activity.startedAt ?? ""}:${showWorkingTime}`
    : "";

  useRegisterComposerStripItem(
    !shouldRegisterStripItem || activity === null
      ? null
      : {
          id: "live-activity",
          category: "live",
          priority: 30,
          drawerGroup: "live",
          tone: "active",
          version,
          renderStrip: ({ drawerOpen, toggleDrawer }) => {
            const inner = (
              <>
                <TimelineWorkingDot key="live-activity-dot" />
                <span
                  className="min-w-0 flex-1 truncate text-foreground"
                  title={activity.detail}
                >
                  {hasTodos ? (
                    <>
                      <span className="font-medium tabular-nums">
                        {`${completedCount}/${todoItems.length} steps`}
                      </span>
                      <span className="text-muted-foreground">
                        {` · ${thinkingSnippet ?? activeStepText ?? activity.label}`}
                      </span>
                    </>
                  ) : (
                    <span className="font-medium">{headline}</span>
                  )}
                </span>
                {showWorkingTime && activity.startedAt !== null ? (
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    <LiveDurationText startedAt={activity.startedAt} />
                  </span>
                ) : null}
              </>
            );

            if (!hasDrawerContent) {
              return <ComposerStripRow role="status">{inner}</ComposerStripRow>;
            }

            return (
              <ComposerStripButton
                role="status"
                drawerOpen={drawerOpen}
                onClick={() => toggleDrawer("live")}
              >
                {inner}
              </ComposerStripButton>
            );
          },
          renderDrawerSection: () => (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  {hasTodos
                    ? `${completedCount}/${todoItems.length} steps`
                    : activity.label}
                </span>
                {showWorkingTime && activity.startedAt !== null ? (
                  <span className="tabular-nums text-muted-foreground">
                    <LiveDurationText startedAt={activity.startedAt} />
                  </span>
                ) : null}
              </div>
              {activity.detail &&
              activity.detail !== activity.label &&
              !hasTodos ? (
                <p className="wrap-anywhere text-muted-foreground">
                  {activity.detail}
                </p>
              ) : null}
              {activity.thinkingDetails ? (
                <TimelineReasoningDetail text={activity.thinkingDetails} />
              ) : null}
              {hasTodos ? (
                <WorkingTodoChecklist items={todoItems} className="mt-0" />
              ) : null}
            </div>
          ),
        },
  );

  return null;
}
