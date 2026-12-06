import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import { cn } from "@omnyo/shared-ui/lib/utils";

export function formatWaitingAge(since: number, now: number): string {
  const elapsed = Math.max(0, now - since);

  if (elapsed < 60_000) return "now";

  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`;

  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`;

  return `${Math.floor(elapsed / 86_400_000)}d`;
}

export function ThreadWaitingStatus({
  providerName,
  since,
  className,
}: {
  providerName: string;
  since: number | null;
  className?: string;
}) {
  const now = useMinuteNow();

  return (
    <span
      data-thread-waiting-status=""
      className={cn(
        "inline-flex min-w-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground",
        className,
      )}
    >
      <span className="min-w-0 truncate">{providerName} is waiting</span>
      {since === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <time
            className="tabular-nums"
            dateTime={new Date(since).toISOString()}
            title={new Date(since).toLocaleString()}
          >
            {formatWaitingAge(since, now)}
          </time>
        </>
      )}
    </span>
  );
}
