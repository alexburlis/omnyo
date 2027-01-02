import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { LiveDurationText } from "@/components/thread/timeline/LiveDurationText";
import { formatRelativeTime } from "@/lib/relative-time";
import type { ComposerActivity } from "./composer-activity";

export function ComposerLiveStatus({
  activity,
  showWorkingTime,
}: {
  activity: ComposerActivity;
  showWorkingTime: boolean;
}) {
  const now = useMinuteNow();
  const { hostLastSeenAt, lastActivityAt, reconnecting, startedAt } = activity;

  const evidence = [
    hostLastSeenAt != null &&
      "Host seen " + formatRelativeTime({ timestamp: hostLastSeenAt, now }),
    lastActivityAt != null &&
      "Last activity " + formatRelativeTime({ timestamp: lastActivityAt, now }),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div data-composer-live-status="" className="min-w-0 px-1 py-1">
      <div className="flex items-center gap-1.5 text-sm">
        <StatusDot
          tone={reconnecting ? "pending" : "active"}
          spin={!reconnecting}
        />
        <span role="status" className="min-w-0 flex-1 truncate font-medium">
          {reconnecting ? "Reconnecting…" : activity.label}
        </span>
        {!reconnecting && showWorkingTime && startedAt !== null ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            <LiveDurationText startedAt={startedAt} />
          </span>
        ) : null}
      </div>
      {evidence && (
        <div className="mt-0.5 pl-5 text-xs text-muted-foreground">
          {evidence}
        </div>
      )}
    </div>
  );
}
