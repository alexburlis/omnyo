import { experimental_inboxClassification } from "@omnyo/plugin-sdk";
import { threadActivityAt, type ChatNode, type ChatTree, type GroupThread } from "./grouping.ts";
import {
  asksWhileWorking,
  readyToArchive,
  shelfRows,
  type InboxEntry,
  type InboxSnapshot,
} from "./inbox.ts";
import type { ShownCard } from "./inbox-layout.ts";
import type { InboxSectionKey } from "./inbox-order.ts";

export type FeedSectionCounts = Readonly<Record<InboxSectionKey, number>>;

export type FeedSection = "inbox" | "waiting" | "shelf" | "running";

export interface FeedItem {
  key: string;
  section: FeedSection;
  entry: InboxEntry;
  shown: ShownCard | null;
  family: ChatNode | null;
  nested: boolean;
  ready: boolean;
}

export interface InboxFeedItems {
  roots: FeedItem[];
  members: Map<string, FeedItem>;
}

const STATE_PRIORITY: Readonly<Record<InboxEntry["state"], number>> = {
  "needs-you": 0,
  failed: 0.5,
  blocked: 0.75,
  working: 1,
  waiting: 2,
  finished: 3,
  resting: 4,
  archive: 5,
};

export function feedItemKey(section: FeedSection, threadId: string): string {
  return `${section}:${threadId}`;
}

export function isHiddenByCoworker(
  entry: InboxEntry,
  coworkerClaims?: ReadonlySet<string>,
): boolean {
  return (
    Boolean(coworkerClaims?.has(entry.threadId)) &&
    !experimental_inboxClassification.needsAttention(entry)
  );
}

export function feedItemSection(item: Pick<FeedItem, "section" | "entry">): InboxSectionKey {
  if (item.section === "shelf") return "shelf";

  if (item.section === "waiting") return "waiting";

  if (item.section === "running") return "run";

  return experimental_inboxClassification.section(item.entry);
}

type FeedThreads = ReadonlyMap<
  string,
  Pick<GroupThread, "createdAt" | "lastMessageAt" | "latestAttentionAt"> & {
    experimental_shelvedAt?: number | null;
  }
>;

export function itemThreadId(item: FeedItem): string {
  return item.family?.thread.id ?? item.entry.threadId;
}

export function itemActivityAt(item: FeedItem, byId: FeedThreads, tree: ChatTree): number {
  const id = itemThreadId(item);
  const node = tree.nodes.get(id);
  const thread = byId.get(id);

  const latestCause =
    item.entry.card?.causes.reduce((max, cause) => Math.max(max, cause.at), 0) ?? 0;

  let best = Math.max(item.entry.sortAt, latestCause);

  if (thread !== undefined) best = Math.max(best, threadActivityAt(thread));

  if (node !== undefined) {
    for (const member of node.family) best = Math.max(best, threadActivityAt(member));
  }

  return best;
}

export function feedStatusRow(item: FeedItem, byId: FeedThreads, tree: ChatTree) {
  const section = feedItemSection(item);

  if (section === "run") {
    const thread = item.family?.thread ?? byId.get(item.entry.threadId);

    return { id: item.key, group: section, at: thread?.createdAt ?? 0 };
  }

  const group =
    section === "waiting" && item.entry.waiting?.group === "on-you" ? "on-you" : section;

  const shelvedAt =
    section === "shelf" ? byId.get(itemThreadId(item))?.experimental_shelvedAt : null;

  return { id: item.key, group, at: shelvedAt ?? itemActivityAt(item, byId, tree) };
}

export function countFeedSections(
  rootItems: readonly Pick<FeedItem, "nested" | "section" | "entry">[],
): FeedSectionCounts {
  const totals: Record<InboxSectionKey, number> = {
    need: 0,
    failed: 0,
    finished: 0,
    ready: 0,
    run: 0,
    waiting: 0,
    shelf: 0,
  };

  for (const item of rootItems) {
    if (item.nested) continue;
    totals[feedItemSection(item)] += 1;
  }

  return totals;
}

export function buildInboxFeedItems({
  snapshot,
  cards,
  tree,
  coworkerClaims,
}: {
  snapshot: InboxSnapshot | null;
  cards: readonly ShownCard[];
  tree: ChatTree;
  coworkerClaims?: ReadonlySet<string>;
}): InboxFeedItems {
  const rowOf =
    (fallback: FeedSection) =>
    (entry: InboxEntry): FeedItem => {
      const section: FeedSection =
        entry.state === "working" && !asksWhileWorking(entry)
          ? "running"
          : entry.state === "waiting"
            ? "waiting"
            : fallback;

      return {
        key: feedItemKey(section, entry.threadId),
        section,
        entry,
        shown: null,
        family: null,
        nested: false,
        ready: readyToArchive(entry),
      };
    };

  const visibleEntry = (entry: InboxEntry) => !isHiddenByCoworker(entry, coworkerClaims);

  const cardItems = cards
    .filter((shown) => visibleEntry(shown.entry))
    .map((shown): FeedItem => ({
      ...rowOf("inbox")(shown.entry),
      shown: shown.entry.card === null ? null : shown,
    }));

  const all =
    snapshot === null
      ? []
      : [
          ...cardItems.filter((item) => !item.ready),
          ...snapshot.running.filter(visibleEntry).map(rowOf("running")),
          ...snapshot.waiting.filter(visibleEntry).map(rowOf("waiting")),
          ...cardItems.filter((item) => item.ready),
          ...shelfRows(snapshot).filter(visibleEntry).map(rowOf("shelf")),
        ];

  const byThread = new Map<string, FeedItem>();

  for (const item of all) {
    if (!byThread.has(item.entry.threadId)) byThread.set(item.entry.threadId, item);
  }

  const continuationRootOf = new Map<string, ChatNode>();

  for (const root of [...tree.roots, ...tree.shelf]) {
    const visitContinuation = (node: ChatNode) => {
      continuationRootOf.set(node.thread.id, root);

      for (const child of node.children) visitContinuation(child);
    };

    for (const child of root.children) {
      if (child.continuation) visitContinuation(child);
    }
  }

  const grouped = new Map<string, FeedItem[]>();

  for (const item of byThread.values()) {
    const threadId = item.entry.threadId;
    const continuationRoot = continuationRootOf.get(threadId);

    const id =
      continuationRoot !== undefined && !experimental_inboxClassification.needsAttention(item.entry)
        ? continuationRoot.thread.id
        : threadId;

    const group = grouped.get(id);

    if (group === undefined) grouped.set(id, [item]);
    else group.push(item);
  }

  const roots: FeedItem[] = [];

  for (const [id, group] of grouped) {
    const node = tree.nodes.get(id);

    const own = group.filter(
      (item) =>
        node?.family.some((thread) => thread.id === item.entry.threadId) &&
        (item.entry.threadId === id || item.entry.state !== "failed"),
    );

    const first = (own.length > 0 ? own : group).reduce<FeedItem | undefined>(
      (best, item) =>
        best === undefined || STATE_PRIORITY[item.entry.state] < STATE_PRIORITY[best.entry.state]
          ? item
          : best,
      undefined,
    );

    if (first === undefined) continue;

    if (node === undefined || (group.length === 1 && first.entry.threadId === id)) {
      roots.push(first);
      continue;
    }

    roots.push({
      ...first,
      key: feedItemKey(first.section, id),
      section: first.section,
      family: node,
      shown: own.length > 0 ? first.shown : null,
      ready: first.ready,
    });
  }

  const rootThreadIds = new Set<string>();

  for (const item of roots) {
    if (item.family !== null) rootThreadIds.add(item.family.thread.id);

    if (item.family === null || !continuationRootOf.has(item.entry.threadId))
      rootThreadIds.add(item.entry.threadId);
  }

  const members = new Map<string, FeedItem>();

  for (const [id, item] of byThread) {
    if (!rootThreadIds.has(id)) members.set(id, { ...item, nested: true });
  }

  return { roots, members };
}
