import { experimental_inboxClassification } from "@omnyo/plugin-sdk";
import type { PluginThreadListProps } from "@omnyo/plugin-sdk/app";
import { buildTree, newestFirst, type ChatNode, type GroupThread } from "./grouping.ts";
import {
  failureSubtitle,
  needsYouSubtitle,
  runningProgress,
  type InboxEntry,
  type InboxSnapshot,
  type RunningProgress,
} from "./inbox.ts";
import { sidebarSubtitle } from "./subtitle.ts";

export type ConversationSpace = NonNullable<
  PluginThreadListProps["experimental_conversationSpace"]
>;

export const inboxOrder = ["Needs you", "Bots", "Results", "Working", "Waiting", "Shelf"] as const;

export type ConversationGroup = (typeof inboxOrder)[number];

export interface Conversation {
  node: ChatNode;
  bot: boolean;
  group: ConversationGroup | null;
  run: { progress: RunningProgress | null } | null;
  summary: string | null;
  failed: boolean;
}

export interface ConversationLine extends Conversation {
  depth: number;
  last: boolean;
  expandable: boolean;
  expanded: boolean;
}

export type ListItem =
  | { kind: "chat"; row: ConversationLine }
  | {
      kind: "heading";
      group: ConversationGroup;
      count: number;
      unread: number;
      expanded: boolean;
    };

function groupFor(
  node: ChatNode,
  bot: boolean,
  entry: InboxEntry | undefined,
): ConversationGroup | null {
  const thread = node.thread;

  if (
    entry?.state === "failed" ||
    entry?.state === "needs-you" ||
    (entry && experimental_inboxClassification.needsAttention(entry)) ||
    (!entry && (thread.hasPendingInteraction || node.state === "need" || node.state === "failed"))
  )
    return "Needs you";

  if (entry?.shelved || thread.shelvedAt != null) return "Shelf";

  if (bot) return "Bots";

  if (entry?.state === "working" || (!entry && node.state === "run")) return "Working";

  if (
    entry?.state === "waiting" ||
    entry?.state === "blocked" ||
    (!entry && ["que", "blk", "ext"].includes(node.state))
  )
    return "Waiting";

  if (
    entry?.state === "finished" ||
    entry?.view === "inbox" ||
    thread.isUnread ||
    node.state === "done"
  )
    return "Results";

  return null;
}

export function conversationModel(
  threads: readonly GroupThread[],
  snapshot: InboxSnapshot | null,
  projectId: string | null,
  archived: boolean,
) {
  const entries = new Map<string, InboxEntry>();
  const automations = new Set<string>();

  if (snapshot) {
    for (const entry of [
      ...snapshot.inbox,
      ...snapshot.running,
      ...snapshot.waiting,
      ...snapshot.shelf,
    ]) {
      if (!entries.has(entry.threadId)) entries.set(entry.threadId, entry);

      if (entry.automationId != null) {
        automations.add(entry.threadId);

        for (const run of entry.runs ?? []) automations.add(run.threadId);
      }
    }
  }

  const visible = threads.filter(
    (t) => !t.isHidden && t.isArchived === archived && (!projectId || projectId === t.projectId),
  );

  const ids = new Set(visible.map((t) => t.id));
  const botOf = (t: GroupThread) => Boolean(t.originPluginId || automations.has(t.id));
  const bots = new Set(visible.flatMap((t) => (botOf(t) ? [t.id] : [])));

  const tree = buildTree(
    visible.map((t) => {
      const parent = t.parentThreadId;
      const detached = parent !== null && (!ids.has(parent) || bots.has(parent) !== bots.has(t.id));

      if (!archived && !detached) return t;

      return {
        ...t,
        isArchived: false,
        parentThreadId: detached ? null : parent,
        lifecycleOwnerThreadId: detached ? null : t.lifecycleOwnerThreadId,
      };
    }),
  );

  const rows = new Map<string, Conversation>();

  for (const node of tree.nodes.values()) {
    const t = node.thread;
    const entry = entries.get(t.id);
    const bot = bots.has(t.id);
    const failed = entry ? entry.state === "failed" : node.state === "failed";
    const group = archived ? null : groupFor(node, bot, entry);

    const run =
      !archived && group !== "Needs you" && (node.state === "run" || entry?.state === "working")
        ? { progress: entry ? runningProgress(entry) : null }
        : null;

    const summary =
      !entry || bot || run
        ? null
        : sidebarSubtitle(
            failed
              ? failureSubtitle(entry)
              : (needsYouSubtitle(entry) ?? entry.recap ?? entry.reason.text),
            t.displayTitle,
          );

    rows.set(t.id, { node, bot, group, run, summary, failed });
  }

  return { tree, rows, ordered: [...rows.values()].sort((a, b) => newestFirst(a.node, b.node)) };
}

export function conversationItems(
  model: ReturnType<typeof conversationModel>,
  space: ConversationSpace,
  expanded: ReadonlySet<string>,
  folded: ReadonlySet<ConversationGroup>,
  query: string,
  projectNames: ReadonlyMap<string, string>,
): ListItem[] {
  const result: ListItem[] = [];
  const needle = query.trim().toLowerCase();

  const matches = ({ node: { thread }, summary }: Conversation) =>
    !needle ||
    [thread.displayTitle, projectNames.get(thread.projectId), summary].some((x) =>
      x?.toLowerCase().includes(needle),
    );

  const push = (row: Conversation, depth = 0, last = false, expandable = false, open = false) => {
    result.push({ kind: "chat", row: { ...row, depth, last, expandable, expanded: open } });
  };

  if (space === "bots") {
    for (const row of model.ordered) if (row.bot && matches(row)) push(row);
  } else if (space === "inbox") {
    for (const group of inboxOrder) {
      const groupRows = model.ordered.filter((row) => row.group === group && matches(row));

      if (!groupRows.length) continue;
      const open = !!needle || !folded.has(group);
      result.push({
        kind: "heading",
        group,
        count: groupRows.length,
        unread: groupRows.filter((row) => row.node.thread.isUnread).length,
        expanded: open,
      });

      if (open) for (const row of groupRows) push(row);
    }
  } else {
    const shown = new Set<string>();

    for (const row of model.ordered) {
      if (row.bot || !matches(row)) continue;
      let id: string | null = row.node.thread.id;

      while (id && !shown.has(id)) {
        shown.add(id);
        id = model.rows.get(id)?.node.parentId ?? null;
      }
    }

    function visit(row: Conversation, depth: number, last: boolean) {
      const { node } = row;
      const children = node.children.filter((child) => shown.has(child.thread.id));
      const open = children.length > 0 && (!!needle || expanded.has(node.thread.id));
      push(row, depth, last, children.length > 0, open);

      if (open)
        children.forEach((child, i) =>
          visit(model.rows.get(child.thread.id)!, depth + 1, i === children.length - 1),
        );
    }

    for (const row of model.ordered) {
      if (!row.bot && !row.node.parentId && shown.has(row.node.thread.id)) visit(row, 0, false);
    }
  }

  return result;
}
