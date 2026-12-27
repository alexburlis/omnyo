import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import type { PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import type { GlanceRpcContract } from "../contract";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;

  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

export function thread(id: string): PluginSidebarThread {
  return {
    id,
    projectId: "proj_one",
    title: id,
    titleFallback: null,
    experimental_subtitle: null,
    experimental_shelvedAt: null,
    experimental_shelfSortKey: null,
    displayTitle: `Chat ${id}`,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0, goals: 0 },
    indicator: "open",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/proj_one/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: null,
    lastMessageAt: null,
    latestAttentionAt: 1,
  };
}

type GlanceHandlers = PluginRpcTestHandlers<GlanceRpcContract>;

export function glanceRpc(overrides: Partial<GlanceHandlers>): GlanceHandlers {
  return {
    "servers.index": () => ({ shelves: [] }),
    "servers.remember": () => ({ active: [], recent: null }),
    "servers.read": () => ({ active: [], recent: null }),
    "servers.restart": () => ({ active: [], recent: null }),
    "card.read": () => ({ view: null }),
    "card.get": () => ({ view: null, conversationSeq: 0 }),
    "card.diff": () => ({
      seenRevision: null,
      revision: null,
      conversationSeq: 0,
      changes: [],
      newReplies: 0,
      moreActivity: false,
    }),
    "card.markSeen": () => ({ ok: true }),
    "cards.index": () => ({ cards: [] }),
    ...overrides,
  };
}
