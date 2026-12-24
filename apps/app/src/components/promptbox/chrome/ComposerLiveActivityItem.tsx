import { buildReasoningPreviewSnippet } from "@omnyo/thread-view";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { DISCLOSURE_CHEVRON_TRANSITION } from "@omnyo/shared-ui/motion";
import { LiveDurationText } from "@/components/thread/timeline/LiveDurationText";
import { TimelineReasoningDetail } from "@/components/thread/timeline/TimelineReasoningDetail";
import { TimelineWorkingDot } from "@/components/thread/timeline/TimelineStatusIndicator";
import { WorkingTodoChecklist } from "@/components/thread/timeline/TimelineWorkingIndicator";
import type { ComposerActivity } from "../composer-activity";
import { useRegisterComposerStripItem } from "./composer-chrome-registry";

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
          drawerGroup: hasDrawerContent ? "live" : undefined,
          tone: "active",
          version,
          renderStrip: ({ drawerOpen, toggleDrawer }) => {
            const inner = (
              <>
                <TimelineWorkingDot />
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
                {hasDrawerContent ? (
                  <Icon
                    name="ChevronUp"
                    className={cn(
                      "size-3 shrink-0 text-muted-foreground",
                      DISCLOSURE_CHEVRON_TRANSITION,
                      drawerOpen && "rotate-180",
                    )}
                    aria-hidden="true"
                  />
                ) : null}
              </>
            );

            if (!hasDrawerContent) {
              return (
                <span
                  role="status"
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-xs"
                >
                  {inner}
                </span>
              );
            }

            return (
              <button
                type="button"
                role="status"
                aria-expanded={drawerOpen}
                onClick={() => toggleDrawer("live")}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-xs hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {inner}
              </button>
            );
          },
          renderDrawerSection: hasDrawerContent
            ? () => (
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
              )
            : undefined,
        },
  );

  return null;
}
