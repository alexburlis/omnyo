import {
  selectInboxNeedsYouEntries,
  type InboxEntry,
  type InboxSnapshot,
} from "@omnyo/domain";
import type {
  ExperimentalNeedsYouItem,
  ExperimentalNeedsYouKind,
  ExperimentalNeedsYouSpace,
  PluginNavPanelProps,
} from "@omnyo/plugin-sdk";

export const NEEDS_YOU_ROUTE_PATH = "/needs-you";

export const RECENT_NOTIFICATIONS_PATH = `${NEEDS_YOU_ROUTE_PATH}?tab=recent`;

export const NEEDS_YOU_SPACE_FILTERS = [
  { id: "all", label: "All" },
  { id: "agents", label: "Agents" },
  { id: "team", label: "Team" },
  { id: "work", label: "Work" },
  { id: "canvas", label: "Canvas" },
  { id: "tools", label: "Tools" },
] as const;

export type NeedsYouSpaceFilter =
  (typeof NEEDS_YOU_SPACE_FILTERS)[number]["id"];

export const NEEDS_YOU_SECTIONS: ReadonlyArray<{
  id: ExperimentalNeedsYouKind;
  label: string;
}> = [
  { id: "waiting", label: "Agents waiting" },
  { id: "failed", label: "Failed" },
  { id: "mention", label: "Mentions and DMs" },
  { id: "review", label: "Reviews" },
  { id: "action", label: "Your actions" },
  { id: "comment", label: "Canvas comments" },
];

export interface NeedsYouRow extends ExperimentalNeedsYouItem {
  key: string;
  details?: readonly string[];
}

function reviewKey(review: NonNullable<NeedsYouRow["experimental_review"]>) {
  return JSON.stringify([
    review.repository.trim().toLowerCase(),
    review.number,
    review.reviewer.trim().toLowerCase(),
  ]);
}

function reviewIdentity(row: NeedsYouRow): string | null {
  const review = row.experimental_review;

  return row.kind === "review" && review ? reviewKey(review) : null;
}

function reviewPriority(row: NeedsYouRow): number {
  const review = row.experimental_review;

  return review?.source === "work" ? (review.archived ? 2 : 1) : 0;
}

export function reconcileNeedsYouReviews(
  rows: readonly NeedsYouRow[],
): NeedsYouRow[] {
  const claims = new Map<string, { index: number; priority: number }>();
  const archivedGithubVersions = new Map<string, number>();

  for (const [index, row] of rows.entries()) {
    const identity = reviewIdentity(row);

    if (identity === null) continue;

    const review = row.experimental_review;

    if (review?.source === "github" && review.archived) {
      if (row.since !== undefined && Number.isFinite(row.since))
        archivedGithubVersions.set(
          identity,
          Math.max(
            archivedGithubVersions.get(identity) ?? -Infinity,
            row.since,
          ),
        );
      continue;
    }

    const priority = reviewPriority(row);
    const current = claims.get(identity);

    if (current === undefined || priority > current.priority)
      claims.set(identity, { index, priority });
  }

  return rows.filter((row, index) => {
    const identity = reviewIdentity(row);

    if (identity === null) return true;

    if (
      claims.get(identity)?.index !== index ||
      row.experimental_review?.archived
    )
      return false;

    const archivedVersion = archivedGithubVersions.get(identity);

    return (
      archivedVersion === undefined ||
      row.since === undefined ||
      !Number.isFinite(row.since) ||
      row.since > archivedVersion
    );
  });
}

export type LunaReviewProps = React.ComponentProps<
  NonNullable<PluginNavPanelProps["experimental_LunaReviews"]>
>;

export function lunaReviewLinks(
  rows: readonly NeedsYouRow[],
  links: LunaReviewProps["links"],
) {
  const visible = new Map(
    links.map((link) => [
      JSON.stringify([link.projectId, link.source, reviewKey(link)]),
      link,
    ]),
  );

  return rows.flatMap((row) => {
    const review = row.experimental_review;

    if (!row.projectId || !review || review.archived || row.kind !== "review")
      return [];

    const key = JSON.stringify([
      row.projectId,
      review.source,
      reviewKey(review),
    ]);

    const link = visible.get(key);

    if (!link) return [];

    return [
      { key, repository: link.repository, number: link.number, open: row.open },
    ];
  });
}

export function inboxNeedsYouEntries(
  snapshot: InboxSnapshot | null,
): InboxEntry[] {
  return selectInboxNeedsYouEntries(snapshot);
}

export function countNeedsYou(
  rows: readonly Pick<NeedsYouRow, "kind" | "space">[],
): {
  total: number;
  needs: number;
  failed: number;
  bySpace: Record<ExperimentalNeedsYouSpace, number>;
} {
  const bySpace = { agents: 0, team: 0, work: 0, canvas: 0, tools: 0 };
  let needs = 0;
  let failed = 0;

  for (const row of rows) {
    bySpace[row.space] += 1;

    if (row.kind === "failed") failed += 1;
    else needs += 1;
  }

  return { total: rows.length, needs, failed, bySpace };
}
