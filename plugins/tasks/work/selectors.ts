import type { WorkItem } from "../shared/work-contract";

export interface WorkNeedsYouItem {
  id: string;
  space: "work";
  kind: "review";
  title: string;
  detail: string;
  href: string;
  actions: Array<{ label: string; href: string }>;
}

export function workNeedsYouKey(
  repo: string,
  number: number,
  userId: string,
): string {
  return `review:github:${repo.toLowerCase()}#${number}:${userId}`;
}

function reviewEntries(items: WorkItem[]) {
  const entries = new Map<
    string,
    { item: WorkItem; review: NonNullable<WorkItem["needsReview"]> }
  >();

  for (const item of items) {
    const review = item.needsReview;

    if (!review) continue;
    const key = `${review.repo.toLowerCase()}#${review.number}`;

    if (!entries.has(key)) entries.set(key, { item, review });
  }

  return [...entries.values()];
}

export function selectWorkNeedsYou(
  items: WorkItem[],
  userId: string,
): WorkNeedsYouItem[] {
  return reviewEntries(items).map(({ item, review }) => ({
    id: workNeedsYouKey(review.repo, review.number, userId),
    space: "work",
    kind: "review",
    title: `Review PR #${review.number}`,
    detail: `${item.key} · ${item.title}`,
    href: `/plugins/tasks/tasks/work/needs_review?item=${encodeURIComponent(item.key)}`,
    actions: [{ label: "Review PR", href: review.url }],
  }));
}

export function workBadgeValue(
  items: WorkItem[],
): { count: number; tone: "attention" } | null {
  const count = reviewEntries(items).length;

  return count === 0 ? null : { count, tone: "attention" };
}

export function filterWorkItemsByAppProject(
  items: WorkItem[],
  appProjectId: string | null,
): WorkItem[] {
  return appProjectId === null
    ? items
    : items.filter((item) => item.appProjectId === appProjectId);
}
