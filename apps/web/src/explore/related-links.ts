import { exploreKey, type ExploreLink } from "./catalog";

const STATIC_RELATED = new Map<string, readonly ExploreLink[]>([
  [
    exploreKey({ kind: "guide", slug: "run-an-agent-on-a-schedule" }),
    [
      {
        kind: "workflow",
        title: "Weekly Content Feed",
        path: "/workflows/weekly-content-feed",
      },
    ],
  ],
  [
    exploreKey({ kind: "workflow", slug: "weekly-content-feed" }),
    [
      {
        kind: "guide",
        title: "Run an agent on a schedule",
        path: "/guides/run-an-agent-on-a-schedule",
      },
    ],
  ],
  [
    exploreKey({ kind: "workflow", slug: "sentry-auto-solve" }),
    [
      {
        kind: "guide",
        title: "Run an agent on a schedule",
        path: "/guides/run-an-agent-on-a-schedule",
      },
    ],
  ],
]);

/** Return pre-resolved related explore links for static guide and workflow routes. */
export function getStaticExploreRelated(
  kind: "guide" | "workflow",
  slug: string,
): ExploreLink[] {
  const entries = STATIC_RELATED.get(exploreKey({ kind, slug }));

  return entries ? entries.map((entry) => ({ ...entry })) : [];
}
