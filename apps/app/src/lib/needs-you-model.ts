import type { InboxEntry, InboxSnapshot } from "@omnyo/domain";
import type {
  ExperimentalNeedsYouItem,
  ExperimentalNeedsYouKind,
  ExperimentalNeedsYouSpace,
} from "@omnyo/plugin-sdk";

export const NEEDS_YOU_ROUTE_PATH = "/needs-you";

export const RECENT_NOTIFICATIONS_PATH = `${NEEDS_YOU_ROUTE_PATH}?tab=recent`;

export const NEEDS_YOU_SPACE_FILTERS = [
  { id: "all", label: "All" },
  { id: "agents", label: "Agents" },
  { id: "team", label: "Team" },
  { id: "work", label: "Work" },
  { id: "canvas", label: "Canvas" },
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

function reviewIdentity(row: NeedsYouRow): string | null {
  const review = row.experimental_review;

  return row.kind === "review" && review
    ? JSON.stringify([
        review.repository.trim().toLowerCase(),
        review.number,
        review.reviewer.trim().toLowerCase(),
      ])
    : null;
}

function reviewPriority(row: NeedsYouRow): number {
  const review = row.experimental_review;

  return review?.source === "work" ? (review.archived ? 2 : 1) : 0;
}

export function reconcileNeedsYouReviews(
  rows: readonly NeedsYouRow[],
): NeedsYouRow[] {
  const claims = new Map<string, { index: number; priority: number }>();

  for (const [index, row] of rows.entries()) {
    const identity = reviewIdentity(row);

    if (identity === null) continue;
    const priority = reviewPriority(row);
    const current = claims.get(identity);

    if (current === undefined || priority > current.priority)
      claims.set(identity, { index, priority });
  }

  return rows.filter((row, index) => {
    const identity = reviewIdentity(row);

    if (identity === null) return true;

    return claims.get(identity)?.index === index && reviewPriority(row) !== 2;
  });
}

export function inboxNeedsYouEntries(
  snapshot: InboxSnapshot | null,
): InboxEntry[] {
  return (
    snapshot?.inbox.filter(
      (entry) => entry.state === "needs-you" || entry.state === "failed",
    ) ?? []
  );
}

export function countNeedsYou(
  rows: readonly Pick<NeedsYouRow, "kind" | "space">[],
): {
  total: number;
  failed: number;
  bySpace: Record<ExperimentalNeedsYouSpace, number>;
} {
  const bySpace = { agents: 0, team: 0, work: 0, canvas: 0, tools: 0 };
  let failed = 0;

  for (const row of rows) {
    bySpace[row.space] += 1;

    if (row.kind === "failed") failed += 1;
  }

  return { total: rows.length, failed, bySpace };
}

export function needsYouBellLabel(total: number, failed: number): string {
  if (total === 0) return "Needs you";

  return `Needs you, ${total} ${total === 1 ? "item" : "items"}${failed > 0 ? `, ${failed} failed` : ""}`;
}
