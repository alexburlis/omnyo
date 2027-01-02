import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { formatRelativeTime } from "@/lib/relative-time";
import type { ComposerActivity } from "./composer-activity";

export function ComposerLiveStatus({
  activity,
}: {
  activity: ComposerActivity;
}) {
  return (
    <div
      data-composer-live-status=""
      className={activity.reconnecting ? "min-w-0 px-1 py-1" : "contents"}
    >
      <span
        role="status"
        className={
          activity.reconnecting
            ? "flex items-center gap-1.5 text-sm font-medium"
            : "sr-only"
        }
      >
        {activity.reconnecting ? <StatusDot tone="pending" /> : null}
        {activity.reconnecting ? "Reconnecting…" : activity.label}
      </span>
      {activity.reconnecting ? <ReconnectEvidence activity={activity} /> : null}
    </div>
  );
}

function ReconnectEvidence({ activity }: { activity: ComposerActivity }) {
  const now = useMinuteNow();
  const { hostLastSeenAt, lastActivityAt } = activity;

  const evidence = [
    hostLastSeenAt != null &&
      "Host seen " + formatRelativeTime({ timestamp: hostLastSeenAt, now }),
    lastActivityAt != null &&
      "Last activity " + formatRelativeTime({ timestamp: lastActivityAt, now }),
  ]
    .filter(Boolean)
    .join(" · ");

  return evidence ? (
    <div className="mt-0.5 pl-5 text-xs text-muted-foreground">{evidence}</div>
  ) : null;
}
