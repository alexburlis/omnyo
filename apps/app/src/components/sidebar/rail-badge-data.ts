import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import type { NavBadge } from "@omnyo/shared-ui/nav-strip";
import type { RailAttentionCounts } from "./railAttention";

export function railBadgeCount(
  badge: ExperimentalPluginNavPanelBadge | null | undefined,
): number {
  const count = badge?.count;

  return typeof count === "number" && Number.isFinite(count)
    ? Math.max(0, Math.floor(count))
    : 0;
}

export function railBadgeHasMark(
  badge: ExperimentalPluginNavPanelBadge | null | undefined,
): boolean {
  return (
    (badge?.tone === "attention" || badge?.tone === "failed") &&
    railBadgeCount(badge) > 0
  );
}

/** An app's mark: how many items wait for the owner. */
export function railSpaceBadge(
  badge: ExperimentalPluginNavPanelBadge | null | undefined,
): NavBadge | undefined {
  const mark = railToolBadge(badge);

  return mark === undefined
    ? undefined
    : { ...mark, count: railBadgeCount(badge) };
}

/** A tool's mark: a dot, because its count is in the tooltip. */
export function railToolBadge(
  badge: ExperimentalPluginNavPanelBadge | null | undefined,
): NavBadge | undefined {
  if (!railBadgeHasMark(badge)) return undefined;

  return { tone: badge?.tone === "failed" ? "failed" : "attention" };
}

export function railBadgeLabel(
  badge: ExperimentalPluginNavPanelBadge | null | undefined,
): string {
  if (!badge) return "";

  if (badge.label) return badge.label;
  const count = railBadgeCount(badge);

  const parts =
    count > 0
      ? [
          `${count} ${badge.tone === "failed" ? "waiting for you, including failures" : badge.tone === "attention" ? "waiting for you" : "items"}`,
        ]
      : [];

  if (badge.running && badge.running > 0)
    parts.push(`${badge.running} running`);

  if (badge.dot) parts.push("Unread activity");

  if (badge.stale) parts.push("May be out of date");

  return parts.join(" · ");
}

export function railAttentionBadge(
  counts: Pick<RailAttentionCounts, "needs" | "failed" | "running">,
): ExperimentalPluginNavPanelBadge {
  return {
    count: counts.needs + counts.failed,
    tone: counts.failed > 0 ? "failed" : "attention",
    running: counts.running,
    label: `${counts.needs} need you · ${counts.failed} failed · ${counts.running} running`,
  };
}

export function aggregateRailBadges(
  badges: Iterable<ExperimentalPluginNavPanelBadge | null | undefined>,
): ExperimentalPluginNavPanelBadge | undefined {
  let count = 0;
  let failed = false;

  for (const badge of badges) {
    if (!railBadgeHasMark(badge)) continue;
    count += railBadgeCount(badge);
    failed ||= badge?.tone === "failed";
  }

  return count > 0
    ? {
        count,
        tone: failed ? "failed" : "attention",
        label: `${count} waiting for you${failed ? " · includes failures" : ""}`,
      }
    : undefined;
}
