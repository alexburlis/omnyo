import type { PendingInteraction } from "@omnyo/domain";
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import { formatShortMessageTime } from "@/components/thread/timeline/MessageActionBar";
import { isBlockingBannerInteraction } from "@/components/thread/timeline/single-ask";

export function ThreadWaitingLine({
  providerName,
  interactions = [],
  hasRequiredNativeQuestion = false,
}: {
  providerName: string;
  interactions?: readonly PendingInteraction[];
  hasRequiredNativeQuestion?: boolean;
}) {
  const now = useMinuteNow();
  const interaction = interactions.find(isBlockingBannerInteraction);

  if (!interaction && !hasRequiredNativeQuestion) return null;

  return (
    <div
      role="status"
      data-thread-waiting-line=""
      className="flex min-h-7 items-center gap-1.5 text-xs text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full bg-attention"
      />
      <span>{providerName} is waiting for you</span>
      {interaction ? (
        <>
          <span aria-hidden="true">·</span>
          <time
            dateTime={new Date(interaction.createdAt).toISOString()}
            title={new Date(interaction.createdAt).toLocaleString()}
          >
            {formatShortMessageTime(interaction.createdAt, new Date(now))}
          </time>
        </>
      ) : null}
    </div>
  );
}
