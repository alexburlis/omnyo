import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import { cn } from "@omnyo/shared-ui/lib/utils";

export function PendingInteractionStopButton({
  onStop,
  stopPending = false,
}: {
  onStop: () => void;
  stopPending?: boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label="Stop run"
      disabled={stopPending}
      className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
      onClick={onStop}
    >
      <Icon
        name={stopPending ? "Spinner" : "Square"}
        className={cn("size-3", stopPending && "animate-spin")}
        aria-hidden
      />
      {stopPending ? "Stopping…" : "Stop"}
    </Button>
  );
}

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
