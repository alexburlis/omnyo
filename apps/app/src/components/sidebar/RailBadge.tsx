import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { railBadgeCount, railBadgeHasMark } from "./rail-badge-data";
import "./RailBadge.css";

interface BadgeProps {
  badge?: ExperimentalPluginNavPanelBadge | null;
  className?: string;
}

export function RailBadge({
  kind,
  badge,
  className,
}: BadgeProps & { kind: "space" | "project" | "tool" }) {
  if (!railBadgeHasMark(badge)) return null;
  const count = railBadgeCount(badge);

  return (
    <span
      aria-hidden="true"
      data-rail-badge={kind}
      data-tone={badge?.tone}
      className={cn(
        "pointer-events-none absolute -top-px -right-px rounded-full ring-2 ring-(--omnyo-rail-surface)",
        kind === "tool"
          ? badge?.tone === "failed"
            ? "size-[7px] bg-destructive"
            : "size-[7px] bg-attention"
          : badge?.tone === "failed"
            ? "bg-destructive text-white"
            : "bg-attention text-[color-mix(in_oklch,var(--attention)_20%,var(--ink))] dark:text-[color-mix(in_oklch,var(--attention)_20%,var(--canvas))]",
        kind === "project"
          ? "size-[9px]"
          : kind === "tool"
            ? undefined
            : "inline-flex h-4 min-w-4 items-center justify-center px-1 text-[10px] leading-none font-semibold tabular-nums",
        className,
      )}
    >
      {kind === "project" || kind === "tool"
        ? null
        : count > 99
          ? "99+"
          : count}
    </span>
  );
}

export function RailBadgeRowIndicator({ badge, className }: BadgeProps) {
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
