import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { railBadgeCount, railBadgeHasMark } from "./rail-badge-data";

/** A tool's badge at the end of its launcher row. */
export function RailBadgeRowIndicator({
  badge,
  className,
}: {
  badge?: ExperimentalPluginNavPanelBadge | null;
  className?: string;
}) {
  const count = railBadgeCount(badge);

  if (count === 0 && !badge?.dot) return null;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums",
        className,
      )}
    >
      {railBadgeHasMark(badge) ? (
        <span
          aria-hidden="true"
          data-rail-row-indicator={badge?.tone}
          className={cn(
            "size-1.5 rounded-full",
            badge?.tone === "failed" ? "bg-destructive" : "bg-attention",
          )}
        />
      ) : null}
      {count > 0 ? count : null}
    </span>
  );
}
