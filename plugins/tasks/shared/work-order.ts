import type { WorkItem } from "./work-contract";

/** Why an item waits on a person; null while it can move on its own. */
export type WorkAttentionKind = "review" | "failing" | "repository";

const ATTENTION_RANK: Record<WorkAttentionKind, number> = {
  review: 0,
  failing: 1,
  repository: 2,
};

const UNATTENDED_RANK = 3;

export function checksFailing(item: WorkItem): boolean {
  const pr = item.pullRequest;

  return (
    pr !== null &&
    pr.access === "approved" &&
    pr.fetchError === null &&
    pr.checks.state === "failing"
  );
}

export function workAttentionKind(item: WorkItem): WorkAttentionKind | null {
  if (item.needsReview !== null) return "review";

  if (checksFailing(item)) return "failing";

  return item.pullRequest?.access === "not_approved" ? "repository" : null;
}

/** Orders items that wait on a person before the rest; the ledger and the board both sort by it first. */
export function byAttention(left: WorkItem, right: WorkItem): number {
  const rank = (item: WorkItem) => {
    const kind = workAttentionKind(item);

    return kind === null ? UNATTENDED_RANK : ATTENTION_RANK[kind];
  };

  return rank(left) - rank(right);
}
