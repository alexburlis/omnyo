import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import type { z } from "zod";
import type { badgeSchema } from "../../contract";

type SentryBadge = z.infer<typeof badgeSchema>;

export function sentryNavBadge(
  badge: SentryBadge,
  stale = false,
): ExperimentalPluginNavPanelBadge | null {
  if (badge.freshness === "unconfigured") return null;
  const outdated = stale || badge.freshness !== "live";

  return {
    count: badge.count,
    tone: "info",
    stale: outdated,
    label: `${outdated ? "Last known: " : ""}${badge.count} open Sentry issues${badge.freshness === "partial" ? " · partial data" : ""}`,
  };
}
