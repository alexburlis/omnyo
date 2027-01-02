import { useCallback, useSyncExternalStore } from "react";
import type { useRpc } from "@omnyo/plugin-sdk/app";
import type { teamChatRpcContract } from "../contract";
import {
  GENERAL_CHANNEL_ID,
  type AttachmentSummary,
  type ChannelBookmark,
  type ChannelKind,
  type ChannelSummary,
  type CustomEmojiSummary,
  type MessageSummary,
  type ReactionSummary,
  type SearchResultItem,
  type SlackIdentitySummary,
  type SlackImportJob,
  type TeamChatBootstrap,
  type TeamProfile,
  type ThreadEntry,
} from "../contract-shared";
import { channelDisplayName } from "./types";

export type TeamChatRpcClient = ReturnType<
  typeof useRpc<typeof teamChatRpcContract>
>;

export interface ChatRealtimeEvent {
  type?: string;
  channelId?: string;
  parentMessageId?: string | null;
  messageId?: string;
  seq?: number;
  lastReadSeq?: number;
  rootMessageId?: string;
  userId?: string;
  pinned?: boolean;
  archivedAt?: number | null;
  onlineUserIds?: string[];
  message?: MessageSummary;
  reactions?: ReactionSummary[];
  channel?: ChannelSummary;
  jobId?: string;
  status?: string;
  phase?: string;
  processedChannels?: number;
  totalChannels?: number;
  processedMessages?: number;
  totalMessages?: number;
  downloadedFiles?: number;
  downloadedBytes?: number;
  skippedFiles?: number;
  currentChannelName?: string | null;
  __handledByStore?: boolean;
}

export type BootstrapPatch = (current: TeamChatBootstrap) => TeamChatBootstrap;

interface BootstrapTxEntry {
  id: number;
  patch: BootstrapPatch;
  settled: boolean;
}

export interface ChannelMessagesState {
  channelId: string;
  messages: MessageSummary[];
  hasMore: boolean;
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  initialLastReadSeq: number | null;
  error: string | null;
}

export interface ThreadPaneState {
  rootMessageId: string;
  rootMessage: MessageSummary | null;
  replies: MessageSummary[];
  channelId: string;
  channelName: string;
  channelKind: ChannelKind;
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

export interface PinsCacheState {
  channelId: string;
  messages: MessageSummary[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

export interface MyThreadsCacheState {
  threads: ThreadEntry[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

export interface DerivedBootstrapIndexes {
  profilesById: ReadonlyMap<string, TeamProfile>;
  allChannels: readonly ChannelSummary[];
  channelsById: ReadonlyMap<string, ChannelSummary>;
  regularChannels: readonly ChannelSummary[];
  dmChannels: readonly ChannelSummary[];
  teammates: readonly TeamProfile[];
  mentionHandles: ReadonlySet<string>;
  userGroupHandles: ReadonlySet<string>;
  customEmojisByName: ReadonlyMap<string, CustomEmojiSummary>;
}

const EMPTY_INDEXES: DerivedBootstrapIndexes = {
  profilesById: new Map(),
  allChannels: [],
  channelsById: new Map(),
  regularChannels: [],
  dmChannels: [],
  teammates: [],
  mentionHandles: new Set(),
  userGroupHandles: new Set(),
  customEmojisByName: new Map(),
};

const EMPTY_CHANNEL_STATE: ChannelMessagesState = {
  channelId: "",
  messages: [],
  hasMore: false,
  loaded: false,
  loading: false,
  loadingMore: false,
  initialLastReadSeq: null,
  error: null,
};

const EMPTY_PINS_STATE: PinsCacheState = {
  channelId: "",
  messages: [],
  loaded: false,
  loading: false,
  error: null,
};

const LAST_CHANNEL_STORAGE_KEY = "team-chat:last-channel";

let memoryLastChannelId: string = GENERAL_CHANNEL_ID;

export function getLastVisitedChannelId(): string {
  try {
    const stored = window.localStorage.getItem(LAST_CHANNEL_STORAGE_KEY);

    if (stored && !stored.startsWith("optimistic_")) {
      return stored;
    }
  } catch {}

  return memoryLastChannelId;
}

export function setLastVisitedChannelId(channelId: string): void {
  if (!channelId || channelId.startsWith("optimistic_")) return;
  memoryLastChannelId = channelId;

  try {
    window.localStorage.setItem(LAST_CHANNEL_STORAGE_KEY, channelId);
  } catch {}
}

export function recomputeBootstrapUnreadTotals(
  bootstrap: TeamChatBootstrap,
): TeamChatBootstrap {
  let totalUnreadCount = 0;
  let mentionOrDmUnreadCount = 0;

  for (const channel of bootstrap.channels) {
    if (channel.muted) continue;
    totalUnreadCount += channel.unreadCount;

    if (channel.kind === "dm") {
      mentionOrDmUnreadCount += channel.unreadCount;
    } else {
      mentionOrDmUnreadCount += channel.mentionUnreadCount;
    }
  }

  return {
    ...bootstrap,
    totalUnreadCount,
    mentionOrDmUnreadCount,
  };
}

export function toggleReactionOptimistic(
  reactions: readonly ReactionSummary[],
  emoji: string,
  currentUserId: string,
): ReactionSummary[] {
  const existing = reactions.find((entry) => entry.emoji === emoji);

  if (existing === undefined) {
    return [
      ...reactions,
      {
        emoji,
        count: 1,
        userIds: [currentUserId],
        reactedByMe: true,
      },
    ];
  }

  if (existing.reactedByMe) {
    const nextCount = existing.count - 1;

    if (nextCount <= 0) {
      return reactions.filter((entry) => entry.emoji !== emoji);
    }

    return reactions.map((entry) =>
      entry.emoji === emoji
        ? {
            ...entry,
            count: nextCount,
            userIds: entry.userIds.filter((uid) => uid !== currentUserId),
            reactedByMe: false,
          }
        : entry,
    );
  }

  return reactions.map((entry) =>
    entry.emoji === emoji
      ? {
          ...entry,
          count: entry.count + 1,
          userIds: entry.userIds.includes(currentUserId)
            ? entry.userIds
            : [...entry.userIds, currentUserId],
          reactedByMe: true,
        }
      : entry,
  );
}

export function applyMessageReactionOptimistic(
  message: MessageSummary,
  emoji: string,
  currentUserId: string,
): MessageSummary {
  return {
    ...message,
    reactions: toggleReactionOptimistic(
      message.reactions,
      emoji,
      currentUserId,
    ),
  };
}

export function applyMessageEditOptimistic(
  message: MessageSummary,
  body: string,
  editedAt: number,
): MessageSummary {
  return {
    ...message,
    body,
    editedAt,
  };
}

export function applyMessageDeleteOptimistic(
  message: MessageSummary,
  deletedAt: number,
): MessageSummary {
  return {
    ...message,
    deletedAt,
  };
}

function normalizeReactionsForViewer(
  reactions: readonly ReactionSummary[],
  viewerUserId: string,
): ReactionSummary[] {
  return reactions.map((r) => ({
    ...r,
    reactedByMe: r.userIds.includes(viewerUserId),
  }));
}

function normalizeMessageForViewer(
  msg: MessageSummary,
  viewerUserId: string,
): MessageSummary {
  if (msg.reactions.length === 0) return msg;

  return {
    ...msg,
    reactions: normalizeReactionsForViewer(msg.reactions, viewerUserId),
  };
}

export function buildDerivedIndexes(
  bootstrap: TeamChatBootstrap,
): DerivedBootstrapIndexes {
  const profilesById = new Map<string, TeamProfile>();
  const teammates: TeamProfile[] = [];
  const mentionHandles = new Set<string>();

  for (const p of bootstrap.profiles) {
    profilesById.set(p.userId, p);
    mentionHandles.add(p.handle.toLowerCase());

    if (
      p.userId !== bootstrap.currentUserId &&
      !p.revokedAt &&
      (p.source ?? "omnyo") === "omnyo"
    ) {
      teammates.push(p);
    }
  }

  const userGroupHandles = new Set<string>();

  for (const g of bootstrap.userGroups ?? []) {
    const lower = g.handle.toLowerCase();
    userGroupHandles.add(lower);
    mentionHandles.add(lower);
  }

  const customEmojisByName = new Map<string, CustomEmojiSummary>();

  for (const emoji of bootstrap.customEmojis ?? []) {
    customEmojisByName.set(emoji.name.toLowerCase(), emoji);
  }

  const archived = bootstrap.archivedChannels ?? [];
  const allChannels = [...bootstrap.channels, ...archived];
  const channelsById = new Map<string, ChannelSummary>();

  for (const ch of allChannels) {
    channelsById.set(ch.id, ch);
  }

  const regularChannels: ChannelSummary[] = [];
  const dmChannels: ChannelSummary[] = [];

  for (const ch of bootstrap.channels) {
    if (ch.kind === "dm") {
      dmChannels.push(ch);
    } else {
      regularChannels.push(ch);
    }
  }

  return {
    profilesById,
    allChannels,
    channelsById,
    regularChannels,
    dmChannels,
    teammates,
    mentionHandles,
    userGroupHandles,
    customEmojisByName,
  };
}

function defaultChannelEntry(channelId: string): ChannelMessagesState {
  return {
    channelId,
    messages: [],
    hasMore: false,
    loaded: false,
    loading: false,
    loadingMore: false,
    initialLastReadSeq: null,
    error: null,
  };
}

function sortMessagesBySeq(messages: MessageSummary[]): MessageSummary[] {
  return [...messages].sort((a, b) => a.seq - b.seq);
}

function upsertChannelMessage(
  messages: readonly MessageSummary[],
  incoming: MessageSummary,
): MessageSummary[] {
  const idx = messages.findIndex((m) => m.id === incoming.id);

  if (idx !== -1) {
    const next = [...messages];
    next[idx] = incoming;

    return next;
  }

  const last = messages.at(-1);

  if (!last || incoming.seq >= last.seq) {
    return [...messages, incoming];
  }

  return sortMessagesBySeq([...messages, incoming]);
}

export class ChatStore {
  private serverBootstrap: TeamChatBootstrap | null = null;
  private lastRawServerBootstrap: TeamChatBootstrap | undefined = undefined;
  private lastBootstrapError: Error | null = null;
  private lastBootstrapRefreshing = false;
  private txs: BootstrapTxEntry[] = [];
  private nextTxId = 1;
  private mergedBootstrapCache: TeamChatBootstrap | undefined = undefined;
  private derivedCache: DerivedBootstrapIndexes = EMPTY_INDEXES;

  private readonly bootstrapListeners = new Set<() => void>();
  private readonly channelListeners = new Map<string, Set<() => void>>();
  private readonly threadListeners = new Map<string, Set<() => void>>();
  private readonly pinListeners = new Map<string, Set<() => void>>();
  private readonly myThreadsListeners = new Set<() => void>();
  private readonly slackImportListeners = new Set<() => void>();

  private readonly channels = new Map<string, ChannelMessagesState>();
  private readonly threads = new Map<string, ThreadPaneState>();
  private readonly pins = new Map<string, PinsCacheState>();

  private slackImportState: {
    job: SlackImportJob | null;
    identities: SlackIdentitySummary[];
    skippedFilesCount: number;
    freeDiskBytes: number;
    maxAllowedBudgetBytes: number;
  } | null = null;

  private inFlightSlackImportLoad: Promise<void> | null = null;
  private readonly pendingChannels = new Map<string, Promise<string>>();
  private readonly resolvedChannelAliases = new Map<string, string>();
  private idlePrefetchScheduled = false;

  private myThreadsState: MyThreadsCacheState = {
    threads: [],
    loaded: false,
    loading: false,
    error: null,
  };

  private readonly inFlightChannelLoads = new Map<string, Promise<void>>();
  private readonly channelReloadQueued = new Set<string>();
  private readonly inFlightJoins = new Map<string, Promise<ChannelSummary>>();
  private readonly inFlightMarkReadSeq = new Map<string, number>();
  private readonly inFlightThreadLoads = new Map<string, Promise<void>>();
  private readonly threadReloadQueued = new Set<string>();
  private readonly inFlightPinLoads = new Map<string, Promise<void>>();
  private inFlightMyThreads: Promise<void> | null = null;
  private myThreadsReloadQueued = false;

  private readonly searchCache = new Map<string, SearchResultItem[]>();
  private readonly channelMutationGen = new Map<string, number>();
  private readonly channelInFlightMutations = new Map<string, number>();
  private readonly threadMutationGen = new Map<string, number>();
  private readonly threadInFlightMutations = new Map<string, number>();
  private readonly latestGenByMessage = new Map<string, number>();
  private globalMutationGen = 0;

  private activeViewedChannelId: string | null = null;
  private activeViewedThreadId: string | null = null;

  private pendingChannelSends: Array<{
    tempId: string;
    channelId: string;
    authorUserId: string;
    body: string;
  }> = [];

  private pendingThreadReplies: Array<{
    tempId: string;
    rootMessageId: string;
    authorUserId: string;
    body: string;
  }> = [];

  private readonly appliedRealtimeMsgIds = new Set<string>();

  invalidateBootstrapFn: (() => void) | null = null;

  private recordRealtimeMsgId(messageId: string): void {
    if (this.appliedRealtimeMsgIds.size >= 500) {
      const oldest = this.appliedRealtimeMsgIds.values().next().value;

      if (oldest !== undefined) {
        this.appliedRealtimeMsgIds.delete(oldest);
      }
    }

    this.appliedRealtimeMsgIds.add(messageId);
  }

  private notifyBootstrap(): void {
    this.mergedBootstrapCache = undefined;

    for (const listener of this.bootstrapListeners) {
      listener();
    }
  }

  private notifyChannel(channelId: string): void {
    const set = this.channelListeners.get(channelId);

    if (!set) return;

    for (const listener of set) {
      listener();
    }
  }

  private notifyThread(rootMessageId: string): void {
    const set = this.threadListeners.get(rootMessageId);

    if (!set) return;

    for (const listener of set) {
      listener();
    }
  }

  private notifyPins(channelId: string): void {
    const set = this.pinListeners.get(channelId);

    if (!set) return;

    for (const listener of set) {
      listener();
    }
  }

  private notifyMyThreads(): void {
    for (const listener of this.myThreadsListeners) {
      listener();
    }
  }

  subscribeBootstrap = (listener: () => void): (() => void) => {
    this.bootstrapListeners.add(listener);

    return () => {
      this.bootstrapListeners.delete(listener);
    };
  };

  subscribeChannel(channelId: string, listener: () => void): () => void {
    let set = this.channelListeners.get(channelId);

    if (!set) {
      set = new Set();
      this.channelListeners.set(channelId, set);
    }

    set.add(listener);

    return () => {
      set.delete(listener);
    };
  }

  subscribeThread(rootMessageId: string, listener: () => void): () => void {
    let set = this.threadListeners.get(rootMessageId);

    if (!set) {
      set = new Set();
      this.threadListeners.set(rootMessageId, set);
    }

    set.add(listener);

    return () => {
      set.delete(listener);
    };
  }

  subscribePins(channelId: string, listener: () => void): () => void {
    let set = this.pinListeners.get(channelId);

    if (!set) {
      set = new Set();
      this.pinListeners.set(channelId, set);
    }

    set.add(listener);

    return () => {
      set.delete(listener);
    };
  }

  subscribeMyThreads = (listener: () => void): (() => void) => {
    this.myThreadsListeners.add(listener);

    return () => {
      this.myThreadsListeners.delete(listener);
    };
  };

  subscribeSlackImport = (listener: () => void): (() => void) => {
    this.slackImportListeners.add(listener);

    return () => {
      this.slackImportListeners.delete(listener);
    };
  };

  private notifySlackImport(): void {
    for (const listener of this.slackImportListeners) {
      listener();
    }
  }

  setActiveRouteView(
    channelId: string | null,
    rootMessageId: string | null,
  ): void {
    this.activeViewedChannelId = channelId;
    this.activeViewedThreadId = rootMessageId;
  }

  getActiveViewedChannelId(): string | null {
    return this.activeViewedChannelId;
  }

  getResolvedChannelId(channelId: string): string {
    let current = channelId;

    for (let i = 0; i < 4; i += 1) {
      const next = this.resolvedChannelAliases.get(current);

      if (!next || next === current) break;
      current = next;
    }

    return current;
  }

  async resolveEffectiveChannelId(channelId: string): Promise<string> {
    const resolved = this.getResolvedChannelId(channelId);
    const pending = this.pendingChannels.get(resolved);

    if (pending) {
      const createdId = await pending;

      return this.getResolvedChannelId(createdId);
    }

    return resolved;
  }

  seedOptimisticChannel(channel: ChannelSummary): void {
    this.channels.set(channel.id, {
      channelId: channel.id,
      messages: [],
      hasMore: false,
      loaded: true,
      loading: false,
      loadingMore: false,
      initialLastReadSeq: channel.lastReadSeq ?? 0,
      error: null,
    });
    this.notifyChannel(channel.id);
  }

  registerPendingChannel(tempId: string, promise: Promise<string>): void {
    this.pendingChannels.set(tempId, promise);
  }

  migrateOptimisticChannel(tempId: string, realChannel: ChannelSummary): void {
    this.resolvedChannelAliases.set(tempId, realChannel.id);
    this.pendingChannels.delete(tempId);

    const tempState = this.channels.get(tempId);

    this.channels.delete(tempId);

    if (tempState) {
      const prevReal = this.ensureChannelEntry(realChannel.id);
      let merged = prevReal.messages;

      for (const msg of tempState.messages) {
        merged = upsertChannelMessage(merged, {
          ...msg,
          channelId: realChannel.id,
        });
      }

      this.channels.set(realChannel.id, {
        ...prevReal,
        channelId: realChannel.id,
        messages: merged,
        loaded: true,
        loading: false,
      });
    }

    const tempGen = this.channelMutationGen.get(tempId);

    if (tempGen !== undefined) {
      const realGen = this.channelMutationGen.get(realChannel.id) ?? 0;

      this.channelMutationGen.set(realChannel.id, Math.max(realGen, tempGen));
      this.channelMutationGen.delete(tempId);
    }

    const tempInFlight = this.channelInFlightMutations.get(tempId);

    if (tempInFlight !== undefined) {
      const realInFlight =
        this.channelInFlightMutations.get(realChannel.id) ?? 0;

      this.channelInFlightMutations.set(
        realChannel.id,
        realInFlight + tempInFlight,
      );
      this.channelInFlightMutations.delete(tempId);
    }

    this.pendingChannelSends = this.pendingChannelSends.map((entry) =>
      entry.channelId === tempId
        ? { ...entry, channelId: realChannel.id }
        : entry,
    );

    if (this.activeViewedChannelId === tempId) {
      this.activeViewedChannelId = realChannel.id;
    }

    this.patchBootstrap((current) => {
      const seen = new Set<string>();
      const nextChannels: ChannelSummary[] = [];

      for (const ch of current.channels) {
        const mapped =
          ch.id === tempId || ch.id === realChannel.id ? realChannel : ch;

        if (!seen.has(mapped.id)) {
          seen.add(mapped.id);
          nextChannels.push(mapped);
        }
      }

      if (!seen.has(realChannel.id)) {
        nextChannels.push(realChannel);
      }

      return recomputeBootstrapUnreadTotals({
        ...current,
        channels: nextChannels,
      });
    });

    this.notifyChannel(tempId);
    this.notifyChannel(realChannel.id);
  }

  rollbackOptimisticChannel(tempId: string): void {
    this.pendingChannels.delete(tempId);
    this.channels.delete(tempId);
    this.pendingChannelSends = this.pendingChannelSends.filter(
      (entry) => entry.channelId !== tempId,
    );
    this.notifyChannel(tempId);
  }

  getBootstrapSnapshot = (): TeamChatBootstrap | undefined => {
    if (this.serverBootstrap === null) return undefined;

    if (this.mergedBootstrapCache === undefined) {
      let acc = this.serverBootstrap;

      for (const tx of this.txs) {
        acc = tx.patch(acc);
      }

      this.mergedBootstrapCache = acc;
      this.derivedCache = buildDerivedIndexes(acc);
    }

    return this.mergedBootstrapCache;
  };

  getDerivedIndexes = (): DerivedBootstrapIndexes => {
    void this.getBootstrapSnapshot();

    return this.derivedCache;
  };

  private installBootstrap(next: TeamChatBootstrap) {
    const previous = this.serverBootstrap;
    this.serverBootstrap = next;

    if (
      !previous ||
      previous === next ||
      (previous.channels === next.channels &&
        previous.archivedChannels === next.archivedChannels)
    )
      return;

    const memberIds = new Set(
      [...next.channels, ...(next.archivedChannels ?? [])]
        .filter((ch) => ch.isMember)
        .map((ch) => ch.id),
    );

    for (const channel of [
      ...previous.channels,
      ...(previous.archivedChannels ?? []),
    ]) {
      if (!channel.isMember || memberIds.has(channel.id)) continue;
      this.mergedBootstrapCache = undefined;
      this.searchCache.clear();
      this.channels.delete(channel.id);
      this.notifyChannel(channel.id);

      if (this.pins.delete(channel.id)) this.notifyPins(channel.id);

      for (const [root, thread] of this.threads) {
        if (thread.channelId !== channel.id) continue;
        this.threads.delete(root);
        this.notifyThread(root);
      }
    }
  }

  private hasLostAccess(channelId: string): boolean {
    return (
      this.serverBootstrap !== null &&
      !this.getDerivedIndexes().channelsById.get(channelId)?.isMember
    );
  }

  syncFromResource(
    data: TeamChatBootstrap | undefined,
    isRefreshing: boolean,
    error: unknown,
    invalidate: () => void,
  ): void {
    this.invalidateBootstrapFn = invalidate;
    this.lastBootstrapError =
      error instanceof Error ? error : error ? new Error(String(error)) : null;

    const dataChanged = data !== this.lastRawServerBootstrap;
    const refreshFinished = this.lastBootstrapRefreshing && !isRefreshing;

    this.lastRawServerBootstrap = data;
    this.lastBootstrapRefreshing = isRefreshing;

    let shouldNotifyBootstrap = false;

    if (dataChanged && data !== undefined) {
      this.installBootstrap(data);
      shouldNotifyBootstrap = true;

      if (
        data.initialChannelMessages &&
        !this.hasLostAccess(data.initialChannelMessages.channelId)
      ) {
        const init = data.initialChannelMessages;
        const existing = this.channels.get(init.channelId);

        if (!existing || (!existing.loaded && !existing.loading)) {
          const ch =
            data.channels.find((c) => c.id === init.channelId) ??
            data.archivedChannels?.find((c) => c.id === init.channelId);

          this.channels.set(init.channelId, {
            channelId: init.channelId,
            messages: init.messages,
            hasMore: init.hasMore,
            loaded: true,
            loading: false,
            loadingMore: false,
            initialLastReadSeq: ch?.lastReadSeq ?? null,
            error: null,
          });
          this.notifyChannel(init.channelId);
        }
      }
    }

    if (
      (dataChanged || refreshFinished) &&
      this.txs.some((entry) => entry.settled)
    ) {
      this.txs = this.txs.filter((entry) => !entry.settled);
      shouldNotifyBootstrap = true;
    }

    if (shouldNotifyBootstrap) {
      this.notifyBootstrap();
    }
  }

  hasBootstrapError(): boolean {
    return this.lastBootstrapError !== null;
  }

  patchBootstrap(patch: BootstrapPatch): void {
    if (this.serverBootstrap === null) return;
    this.installBootstrap(patch(this.serverBootstrap));
    this.notifyBootstrap();
  }

  patchChannelInBootstrap(
    channelId: string,
    updater: (channel: ChannelSummary) => ChannelSummary,
  ): void {
    this.patchBootstrap((current) => ({
      ...current,
      channels: current.channels.map((ch) =>
        ch.id === channelId ? updater(ch) : ch,
      ),
      archivedChannels: (current.archivedChannels ?? []).map((ch) =>
        ch.id === channelId ? updater(ch) : ch,
      ),
    }));
  }

  beginOptimistic(patch: BootstrapPatch): {
    commit: (invalidate?: () => void) => void;
    rollback: () => void;
  } {
    const id = this.nextTxId++;
    this.txs = [...this.txs, { id, patch, settled: false }];
    this.notifyBootstrap();

    return {
      commit: (invalidate) => {
        if (invalidate) {
          this.txs = this.txs.map((entry) =>
            entry.id === id ? { ...entry, settled: true } : entry,
          );
          invalidate();
        } else {
          const entry = this.txs.find((item) => item.id === id);

          if (entry && this.serverBootstrap !== null) {
            this.installBootstrap(entry.patch(this.serverBootstrap));
            this.txs = this.txs.filter((item) => item.id !== id);
            this.notifyBootstrap();
          }
        }
      },
      rollback: () => {
        const next = this.txs.filter((entry) => entry.id !== id);

        if (next.length !== this.txs.length) {
          this.txs = next;
          this.notifyBootstrap();
        }
      },
    };
  }

  getChannelState(channelId: string): ChannelMessagesState {
    return this.channels.get(channelId) ?? EMPTY_CHANNEL_STATE;
  }

  private ensureChannelEntry(channelId: string): ChannelMessagesState {
    let entry = this.channels.get(channelId);

    if (!entry) {
      entry = defaultChannelEntry(channelId);
      this.channels.set(channelId, entry);
    }

    return entry;
  }

  private setChannelState(
    channelId: string,
    updater: (prev: ChannelMessagesState) => ChannelMessagesState,
  ): void {
    const next = updater(this.ensureChannelEntry(channelId));
    this.channels.set(channelId, next);
    this.notifyChannel(channelId);
  }

  async ensureJoined(rpc: TeamChatRpcClient, channelId: string): Promise<void> {
    const bootstrap = this.getBootstrapSnapshot();
    const channel = bootstrap?.channels.find((c) => c.id === channelId);

    if (
      !channel ||
      channel.isMember ||
      channel.kind !== "public" ||
      channel.archivedAt !== null
    ) {
      return;
    }

    const existingJoin = this.inFlightJoins.get(channelId);

    if (existingJoin) {
      await existingJoin;

      return;
    }

    const joinTx = this.beginOptimistic((current) => ({
      ...current,
      channels: current.channels.map((ch) =>
        ch.id === channelId
          ? {
              ...ch,
              isMember: true,
              memberUserIds: ch.memberUserIds.includes(current.currentUserId)
                ? ch.memberUserIds
                : [...ch.memberUserIds, current.currentUserId],
            }
          : ch,
      ),
    }));

    const joinPromise = (
      rpc.call("channels.join", { channelId }, { pageLoad: true }) as Promise<{
        channel: ChannelSummary;
      }>
    )
      .then((res) => {
        joinTx.rollback();
        this.patchBootstrap((current) => ({
          ...current,
          channels: current.channels.map((ch) =>
            ch.id === channelId ? res.channel : ch,
          ),
        }));

        return res.channel;
      })
      .catch((err) => {
        joinTx.rollback();
        throw err;
      })
      .finally(() => {
        this.inFlightJoins.delete(channelId);
      });

    this.inFlightJoins.set(channelId, joinPromise);
    await joinPromise;
  }

  markChannelRead(
    rpc: TeamChatRpcClient,
    channelId: string,
    seq: number,
  ): void {
    if (seq <= 0 || channelId.startsWith("optimistic_")) return;

    const bootstrap = this.getBootstrapSnapshot();
    const channel = bootstrap?.channels.find((c) => c.id === channelId);
    const currentRead = channel?.lastReadSeq ?? 0;
    const pendingSeq = this.inFlightMarkReadSeq.get(channelId) ?? 0;

    if (seq <= Math.max(currentRead, pendingSeq)) {
      return;
    }

    this.inFlightMarkReadSeq.set(channelId, seq);

    const readTx = this.beginOptimistic((current) =>
      recomputeBootstrapUnreadTotals({
        ...current,
        channels: current.channels.map((ch) =>
          ch.id === channelId
            ? {
                ...ch,
                lastReadSeq: Math.max(ch.lastReadSeq, seq),
                unreadCount: 0,
                mentionUnreadCount: 0,
              }
            : ch,
        ),
      }),
    );

    void (
      rpc.call(
        "reads.mark",
        { channelId, seq },
        { handlesConnectionFailure: true },
      ) as Promise<{
        channelId: string;
        lastReadSeq: number;
      }>
    )
      .then(
        (res) => {
          readTx.rollback();
          this.patchBootstrap((current) =>
            recomputeBootstrapUnreadTotals({
              ...current,
              channels: current.channels.map((ch) =>
                ch.id === channelId
                  ? {
                      ...ch,
                      lastReadSeq: Math.max(ch.lastReadSeq, res.lastReadSeq),
                      unreadCount: 0,
                      mentionUnreadCount: 0,
                    }
                  : ch,
              ),
            }),
          );
        },
        () => {
          readTx.rollback();
        },
      )
      .finally(() => {
        if (this.inFlightMarkReadSeq.get(channelId) === seq) {
          this.inFlightMarkReadSeq.delete(channelId);
        }
      });
  }

  async loadChannel(
    rpc: TeamChatRpcClient,
    channelId: string,
    options?: { silent?: boolean; force?: boolean; skipMarkRead?: boolean },
  ): Promise<void> {
    if (!channelId || channelId.startsWith("optimistic_")) {
      return;
    }

    const current = this.ensureChannelEntry(channelId);

    if (current.loaded && !options?.force) {
      if (!options?.skipMarkRead) {
        const ch = this.getBootstrapSnapshot()?.channels.find(
          (c) => c.id === channelId,
        );

        if (ch && ch.latestSeq > ch.lastReadSeq) {
          this.markChannelRead(rpc, channelId, ch.latestSeq);
        }
      }

      return;
    }

    const existingPromise = this.inFlightChannelLoads.get(channelId);

    if (existingPromise) {
      if (options?.force) {
        this.channelReloadQueued.add(channelId);
      }

      await existingPromise;

      return;
    }

    const startedGen = this.channelMutationGen.get(channelId) ?? 0;

    if (!options?.silent && !current.loaded) {
      this.setChannelState(channelId, (prev) => ({
        ...prev,
        loading: true,
        error: null,
      }));
    }

    const loadPromise = (async () => {
      try {
        if (!options?.skipMarkRead) {
          await this.ensureJoined(rpc, channelId);
        }

        const res = (await rpc.call(
          "messages.list",
          {
            channelId,
            limit: 50,
          },
          { pageLoad: true },
        )) as {
          channel: ChannelSummary;
          messages: MessageSummary[];
          hasMore: boolean;
        };

        if (this.hasLostAccess(channelId)) return;

        const muts = this.channelInFlightMutations.get(channelId) ?? 0;
        const curGen = this.channelMutationGen.get(channelId) ?? 0;

        this.setChannelState(channelId, (prev) => ({
          ...prev,
          ...(muts === 0 && curGen === startedGen
            ? { messages: res.messages, hasMore: res.hasMore }
            : {}),
          loaded: true,
          loading: false,
          initialLastReadSeq:
            prev.initialLastReadSeq ?? res.channel.lastReadSeq,
          error: null,
        }));

        if (
          !options?.skipMarkRead &&
          res.channel.latestSeq > res.channel.lastReadSeq
        ) {
          this.markChannelRead(rpc, channelId, res.channel.latestSeq);
        }
      } catch (err) {
        this.setChannelState(channelId, (prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : "Could not load messages",
        }));
      } finally {
        this.inFlightChannelLoads.delete(channelId);

        if (this.channelReloadQueued.has(channelId)) {
          this.channelReloadQueued.delete(channelId);
          void this.loadChannel(rpc, channelId, {
            silent: true,
            force: true,
            skipMarkRead: options?.skipMarkRead,
          });
        }
      }
    })();

    this.inFlightChannelLoads.set(channelId, loadPromise);
    await loadPromise;
  }

  prefetchChannel(rpc: TeamChatRpcClient, channelId: string): void {
    if (!channelId || channelId.startsWith("optimistic_")) return;

    const ch = this.getBootstrapSnapshot()?.channels.find(
      (c) => c.id === channelId,
    );

    if (!ch || !ch.isMember) return;
    const state = this.channels.get(channelId);

    if (state?.loaded || this.inFlightChannelLoads.has(channelId)) return;

    void this.loadChannel(rpc, channelId, {
      silent: true,
      skipMarkRead: true,
    });
  }

  prefetchIdleChannels(
    rpc: TeamChatRpcClient,
    excludeChannelId: string | null,
  ): void {
    if (isTestRuntime() || this.idlePrefetchScheduled) return;

    if (typeof window === "undefined") return;

    const bootstrap = this.getBootstrapSnapshot();

    if (!bootstrap) return;

    const activeChannel = excludeChannelId
      ? (bootstrap.channels.find((ch) => ch.id === excludeChannelId) ??
        bootstrap.archivedChannels?.find((ch) => ch.id === excludeChannelId))
      : undefined;

    const shouldPrefetchActivePins =
      activeChannel &&
      (activeChannel.pinnedCount ?? 0) > 0 &&
      !this.pins.get(activeChannel.id)?.loaded &&
      !this.inFlightPinLoads.has(activeChannel.id);

    const activeThreadRootIds = excludeChannelId
      ? (this.channels.get(excludeChannelId)?.messages ?? [])
          .filter(
            (m) =>
              m.parentMessageId === null &&
              m.replyCount > 0 &&
              !this.threads.get(m.id)?.loaded &&
              !this.inFlightThreadLoads.has(m.id),
          )
          .slice(-3)
          .reverse()
          .map((m) => m.id)
      : [];

    const candidates = bootstrap.channels
      .filter(
        (ch) =>
          !ch.id.startsWith("optimistic_") &&
          ch.id !== excludeChannelId &&
          ch.isMember &&
          ch.archivedAt === null &&
          !this.channels.get(ch.id)?.loaded &&
          !this.inFlightChannelLoads.has(ch.id),
      )
      .sort((a, b) => (b.unreadCount > 0 ? 1 : 0) - (a.unreadCount > 0 ? 1 : 0))
      .slice(0, 6);

    if (
      candidates.length === 0 &&
      !shouldPrefetchActivePins &&
      activeThreadRootIds.length === 0
    ) {
      return;
    }

    this.idlePrefetchScheduled = true;

    const run = async () => {
      try {
        if (shouldPrefetchActivePins && activeChannel) {
          await this.loadPins(rpc, activeChannel.id, { silent: true }).catch(
            () => undefined,
          );
        }

        for (const rootId of activeThreadRootIds) {
          if (
            !this.threads.get(rootId)?.loaded &&
            !this.inFlightThreadLoads.has(rootId)
          ) {
            await this.loadThread(rpc, rootId, { silent: true }).catch(
              () => undefined,
            );
          }
        }

        for (const ch of candidates) {
          if (
            this.channels.get(ch.id)?.loaded ||
            this.inFlightChannelLoads.has(ch.id)
          ) {
            continue;
          }

          await this.loadChannel(rpc, ch.id, {
            silent: true,
            skipMarkRead: true,
          }).catch(() => undefined);
        }
      } finally {
        this.idlePrefetchScheduled = false;
      }
    };

    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(
        () => {
          void run();
        },
        { timeout: 1200 },
      );
    } else {
      window.setTimeout(() => {
        void run();
      }, 150);
    }
  }

  async loadMoreChannel(
    rpc: TeamChatRpcClient,
    channelId: string,
  ): Promise<void> {
    const state = this.ensureChannelEntry(channelId);
    const oldestSeq = state.messages[0]?.seq;

    if (!oldestSeq || state.loadingMore) return;

    this.setChannelState(channelId, (prev) => ({
      ...prev,
      loadingMore: true,
    }));

    try {
      const res = (await rpc.call(
        "messages.list",
        {
          channelId,
          beforeSeq: oldestSeq,
          limit: 50,
        },
        { pageLoad: true },
      )) as {
        channel: ChannelSummary;
        messages: MessageSummary[];
        hasMore: boolean;
      };

      if (this.hasLostAccess(channelId)) return;

      this.setChannelState(channelId, (prev) => {
        const existingIds = new Set(prev.messages.map((m) => m.id));
        const older = res.messages.filter((m) => !existingIds.has(m.id));

        return {
          ...prev,
          messages: [...older, ...prev.messages],
          hasMore: res.hasMore,
          loadingMore: false,
        };
      });
    } catch {
      this.setChannelState(channelId, (prev) => ({
        ...prev,
        loadingMore: false,
      }));
    }
  }

  private findMessageInAnyChannel(
    messageId: string,
  ): MessageSummary | undefined {
    for (const entry of this.channels.values()) {
      const found = entry.messages.find((m) => m.id === messageId);

      if (found) return found;
    }

    return undefined;
  }

  private findMessageAnywhere(messageId: string): MessageSummary | undefined {
    const inChannel = this.findMessageInAnyChannel(messageId);

    if (inChannel) return inChannel;

    for (const pinEntry of this.pins.values()) {
      const found = pinEntry.messages.find((m) => m.id === messageId);

      if (found) return found;
    }

    for (const threadEntry of this.threads.values()) {
      if (threadEntry.rootMessage?.id === messageId) {
        return threadEntry.rootMessage;
      }

      const found = threadEntry.replies.find((r) => r.id === messageId);

      if (found) return found;
    }

    return undefined;
  }

  private patchMessageEverywhere(
    messageId: string,
    updater: (msg: MessageSummary) => MessageSummary,
  ): void {
    for (const [channelId, entry] of this.channels) {
      const idx = entry.messages.findIndex((m) => m.id === messageId);

      if (idx !== -1) {
        const nextMessages = [...entry.messages];
        nextMessages[idx] = updater(entry.messages[idx]!);
        this.channels.set(channelId, {
          ...entry,
          messages: nextMessages,
        });
        this.notifyChannel(channelId);
      }
    }

    for (const [rootId, entry] of this.threads) {
      let changed = false;
      let nextRoot = entry.rootMessage;

      if (nextRoot && nextRoot.id === messageId) {
        nextRoot = updater(nextRoot);
        changed = true;
      }

      const replyIdx = entry.replies.findIndex((r) => r.id === messageId);
      let nextReplies = entry.replies;

      if (replyIdx !== -1) {
        nextReplies = [...entry.replies];
        nextReplies[replyIdx] = updater(entry.replies[replyIdx]!);
        changed = true;
      }

      if (changed) {
        this.threads.set(rootId, {
          ...entry,
          rootMessage: nextRoot,
          replies: nextReplies,
        });
        this.notifyThread(rootId);
      }
    }

    for (const [channelId, pinEntry] of this.pins) {
      const idx = pinEntry.messages.findIndex((m) => m.id === messageId);

      if (idx !== -1) {
        const next = updater(pinEntry.messages[idx]!);

        const nextMsgs =
          next.deletedAt !== null || next.pinned === false
            ? pinEntry.messages.filter((m) => m.id !== messageId)
            : pinEntry.messages.map((m) => (m.id === messageId ? next : m));

        this.pins.set(channelId, { ...pinEntry, messages: nextMsgs });
        this.notifyPins(channelId);
      }
    }

    if (this.myThreadsState.loaded) {
      let changed = false;

      const nextThreads = this.myThreadsState.threads.map((item) => {
        let rootMessage = item.rootMessage;
        let replies = item.replies;
        let itemChanged = false;

        if (rootMessage.id === messageId) {
          rootMessage = updater(rootMessage);
          itemChanged = true;
        }

        const rIdx = replies.findIndex((r) => r.id === messageId);

        if (rIdx !== -1) {
          replies = [...replies];
          replies[rIdx] = updater(replies[rIdx]!);
          itemChanged = true;
        }

        if (!itemChanged) return item;
        changed = true;

        return { ...item, rootMessage, replies };
      });

      if (changed) {
        this.myThreadsState = { ...this.myThreadsState, threads: nextThreads };
        this.notifyMyThreads();
      }
    }
  }

  private bumpChannelMutation(channelId: string, delta: 1 | -1): number {
    const gen = ++this.globalMutationGen;

    if (delta === 1) {
      this.channelMutationGen.set(channelId, gen);
    }

    const nextCount = Math.max(
      0,
      (this.channelInFlightMutations.get(channelId) ?? 0) + delta,
    );

    this.channelInFlightMutations.set(channelId, nextCount);

    return gen;
  }

  private bumpThreadMutation(rootMessageId: string, delta: 1 | -1): number {
    const gen = ++this.globalMutationGen;

    if (delta === 1) {
      this.threadMutationGen.set(rootMessageId, gen);
    }

    const nextCount = Math.max(
      0,
      (this.threadInFlightMutations.get(rootMessageId) ?? 0) + delta,
    );

    this.threadInFlightMutations.set(rootMessageId, nextCount);

    return gen;
  }

  async sendChannelMessage(
    rpc: TeamChatRpcClient,
    args: {
      channelId: string;
      body: string;
      attachmentIds: string[];
      attachments?: AttachmentSummary[];
      resolveAttachments?: () => Promise<AttachmentSummary[]>;
      currentUserId: string;
    },
  ): Promise<MessageSummary> {
    const initialChannelId = this.getResolvedChannelId(args.channelId);
    const gen = this.bumpChannelMutation(initialChannelId, 1);
    const tempId = `optimistic_msg_${gen}_${Date.now()}`;
    const now = Date.now();
    const state = this.ensureChannelEntry(initialChannelId);

    const optimisticMessage: MessageSummary = {
      id: tempId,
      channelId: initialChannelId,
      seq: (state.messages.at(-1)?.seq ?? 0) + 1,
      parentMessageId: null,
      broadcastToChannel: false,
      authorUserId: args.currentUserId,
      body: args.body,
      createdAt: now,
      editedAt: null,
      deletedAt: null,
      reactions: [],
      attachments: args.attachments ?? [],
      replyCount: 0,
      latestReplyAt: null,
      replyParticipantUserIds: [],
      mentionUserIds: [],
      mentionsChannel: false,
    };

    this.setChannelState(initialChannelId, (prev) => ({
      ...prev,
      messages: [...prev.messages, optimisticMessage],
    }));

    this.pendingChannelSends.push({
      tempId,
      channelId: initialChannelId,
      authorUserId: args.currentUserId,
      body: args.body,
    });

    this.searchCache.clear();

    let resolvedChannelId = initialChannelId;

    try {
      resolvedChannelId =
        await this.resolveEffectiveChannelId(initialChannelId);

      let finalAttachments = args.attachments;
      let finalAttachmentIds = args.attachmentIds;

      if (args.resolveAttachments) {
        finalAttachments = await args.resolveAttachments();
        finalAttachmentIds = finalAttachments.map((a) => a.id);

        this.setChannelState(
          this.getResolvedChannelId(resolvedChannelId),
          (prev) => ({
            ...prev,
            messages: prev.messages.map((entry) =>
              entry.id === tempId
                ? { ...entry, attachments: finalAttachments! }
                : entry,
            ),
          }),
        );
      }

      const { message } = (await rpc.call("messages.send", {
        channelId: resolvedChannelId,
        body: args.body,
        attachmentIds: finalAttachmentIds,
      })) as { message: MessageSummary };

      const targetChannelId = this.getResolvedChannelId(resolvedChannelId);

      this.recordRealtimeMsgId(message.id);
      this.pendingChannelSends = this.pendingChannelSends.filter(
        (entry) => entry.tempId !== tempId,
      );

      this.setChannelState(targetChannelId, (prev) => {
        const hasReal = prev.messages.some((entry) => entry.id === message.id);

        if (hasReal) {
          return {
            ...prev,
            messages: prev.messages.filter((entry) => entry.id !== tempId),
          };
        }

        return {
          ...prev,
          messages: prev.messages.map((entry) =>
            entry.id === tempId ? message : entry,
          ),
        };
      });

      this.patchBootstrap((current) => ({
        ...current,
        channels: current.channels.map((ch) =>
          ch.id === targetChannelId
            ? {
                ...ch,
                latestSeq: Math.max(ch.latestSeq, message.seq),
                lastReadSeq: Math.max(ch.lastReadSeq, message.seq),
              }
            : ch,
        ),
      }));

      return message;
    } catch (err) {
      const cleanupId = this.getResolvedChannelId(resolvedChannelId);

      this.pendingChannelSends = this.pendingChannelSends.filter(
        (entry) => entry.tempId !== tempId,
      );
      this.setChannelState(cleanupId, (prev) => ({
        ...prev,
        messages: prev.messages.filter((entry) => entry.id !== tempId),
      }));
      throw err;
    } finally {
      this.bumpChannelMutation(
        this.getResolvedChannelId(resolvedChannelId),
        -1,
      );
    }
  }

  private async runOptimisticMessageMutation<TResult>({
    channelId,
    rootMessageId,
    messageId,
    optimisticPatch,
    clearSearchCache = false,
    call,
    applyResult,
    onFailure,
  }: {
    channelId?: string;
    rootMessageId?: string;
    messageId: string;
    optimisticPatch: (msg: MessageSummary) => MessageSummary;
    clearSearchCache?: boolean;
    call: () => Promise<TResult>;
    applyResult: (msg: MessageSummary, res: TResult) => MessageSummary;
    onFailure?: (err: unknown) => void;
  }): Promise<void> {
    const previous =
      this.findMessageInAnyChannel(messageId) ??
      (rootMessageId
        ? this.findMessageInThread(rootMessageId, messageId)
        : undefined);

    if (!previous) return;

    const targetChannelId = channelId ?? previous.channelId;
    const gen = this.bumpChannelMutation(targetChannelId, 1);

    if (rootMessageId) {
      this.bumpThreadMutation(rootMessageId, 1);
    }

    this.latestGenByMessage.set(messageId, gen);
    this.patchMessageEverywhere(messageId, optimisticPatch);

    if (clearSearchCache) this.searchCache.clear();

    try {
      const res = await call();

      if (this.latestGenByMessage.get(messageId) === gen) {
        this.patchMessageEverywhere(messageId, (msg) => applyResult(msg, res));
      }
    } catch (err: unknown) {
      if (this.latestGenByMessage.get(messageId) === gen) {
        this.patchMessageEverywhere(messageId, () => previous);
      }

      if (onFailure) {
        onFailure(err);

        return;
      }

      throw err;
    } finally {
      this.bumpChannelMutation(targetChannelId, -1);

      if (rootMessageId) {
        this.bumpThreadMutation(rootMessageId, -1);
      }
    }
  }

  toggleReaction(
    rpc: TeamChatRpcClient,
    args: {
      channelId?: string;
      rootMessageId?: string;
      messageId: string;
      emoji: string;
      currentUserId: string;
      onError?: (msg: string) => void;
    },
  ): void {
    void this.runOptimisticMessageMutation({
      channelId: args.channelId,
      rootMessageId: args.rootMessageId,
      messageId: args.messageId,
      optimisticPatch: (msg) =>
        applyMessageReactionOptimistic(msg, args.emoji, args.currentUserId),
      call: () =>
        rpc.call("reactions.toggle", {
          messageId: args.messageId,
          emoji: args.emoji,
        }) as Promise<{
          messageId: string;
          channelId: string;
          parentMessageId: string | null;
          reactions: ReactionSummary[];
        }>,
      applyResult: (msg, res) => ({
        ...msg,
        reactions: normalizeReactionsForViewer(
          res.reactions,
          args.currentUserId,
        ),
      }),
      onFailure: (err) => {
        args.onError?.(
          err instanceof Error ? err.message : "Could not update reaction",
        );
      },
    });
  }

  editMessage(
    rpc: TeamChatRpcClient,
    args: {
      channelId?: string;
      rootMessageId?: string;
      messageId: string;
      body: string;
    },
  ): Promise<void> {
    return this.runOptimisticMessageMutation({
      channelId: args.channelId,
      rootMessageId: args.rootMessageId,
      messageId: args.messageId,
      clearSearchCache: true,
      optimisticPatch: (msg) =>
        applyMessageEditOptimistic(msg, args.body, Date.now()),
      call: () =>
        rpc.call("messages.edit", {
          messageId: args.messageId,
          body: args.body,
        }) as Promise<{ message: MessageSummary }>,
      applyResult: (_msg, res) => res.message,
    });
  }

  deleteMessage(
    rpc: TeamChatRpcClient,
    args: {
      channelId?: string;
      rootMessageId?: string;
      messageId: string;
    },
  ): Promise<void> {
    return this.runOptimisticMessageMutation({
      channelId: args.channelId,
      rootMessageId: args.rootMessageId,
      messageId: args.messageId,
      clearSearchCache: true,
      optimisticPatch: (msg) => applyMessageDeleteOptimistic(msg, Date.now()),
      call: () =>
        rpc.call("messages.delete", {
          messageId: args.messageId,
        }) as Promise<{ message: MessageSummary }>,
      applyResult: (_msg, res) => res.message,
    });
  }

  togglePin(
    rpc: TeamChatRpcClient,
    args: {
      channelId: string;
      messageId: string;
      nextPinned: boolean;
      currentUserId: string;
      onError?: (msg: string) => void;
    },
  ): void {
    const previous = this.findMessageAnywhere(args.messageId);
    const prevPinEntry = this.pins.get(args.channelId);
    const delta = args.nextPinned ? 1 : -1;

    this.patchMessageEverywhere(args.messageId, (entry) => ({
      ...entry,
      pinned: args.nextPinned,
      pinnedBy: args.nextPinned ? args.currentUserId : null,
      pinnedAt: args.nextPinned ? Date.now() : null,
    }));

    const pinEntry = this.pins.get(args.channelId);

    if (pinEntry?.loaded) {
      if (!args.nextPinned) {
        this.pins.set(args.channelId, {
          ...pinEntry,
          messages: pinEntry.messages.filter((m) => m.id !== args.messageId),
        });
        this.notifyPins(args.channelId);
      } else if (previous) {
        const pinnedMsg: MessageSummary = {
          ...previous,
          pinned: true,
          pinnedBy: args.currentUserId,
          pinnedAt: Date.now(),
        };

        this.pins.set(args.channelId, {
          ...pinEntry,
          messages: [
            pinnedMsg,
            ...pinEntry.messages.filter((m) => m.id !== args.messageId),
          ],
        });
        this.notifyPins(args.channelId);
      }
    }

    this.patchBootstrap((current) => ({
      ...current,
      channels: current.channels.map((ch) =>
        ch.id === args.channelId
          ? {
              ...ch,
              pinnedCount: Math.max(0, (ch.pinnedCount ?? 0) + delta),
            }
          : ch,
      ),
    }));

    const req = (
      args.nextPinned
        ? rpc.call("messages.pin", { messageId: args.messageId })
        : rpc.call("messages.unpin", { messageId: args.messageId })
    ) as Promise<{ message: MessageSummary }>;

    void req.then(
      ({ message }) => {
        this.patchMessageEverywhere(args.messageId, () =>
          normalizeMessageForViewer(message, args.currentUserId),
        );
      },
      (err: unknown) => {
        if (previous) {
          this.patchMessageEverywhere(args.messageId, () => previous);
        }

        if (prevPinEntry !== undefined) {
          this.pins.set(args.channelId, prevPinEntry);
          this.notifyPins(args.channelId);
        }

        this.patchBootstrap((current) => ({
          ...current,
          channels: current.channels.map((ch) =>
            ch.id === args.channelId
              ? {
                  ...ch,
                  pinnedCount: Math.max(0, (ch.pinnedCount ?? 0) - delta),
                }
              : ch,
          ),
        }));

        args.onError?.(
          err instanceof Error ? err.message : "Could not update pin",
        );
      },
    );
  }

  getPinsState(channelId: string): PinsCacheState {
    return this.pins.get(channelId) ?? EMPTY_PINS_STATE;
  }

  async loadPins(
    rpc: TeamChatRpcClient,
    channelId: string,
    options?: { force?: boolean; silent?: boolean },
  ): Promise<void> {
    if (!channelId || channelId.startsWith("optimistic_")) return;
    const existing = this.pins.get(channelId);

    if (existing?.loaded && !options?.force) {
      return;
    }

    const inFlight = this.inFlightPinLoads.get(channelId);

    if (inFlight) {
      await inFlight;

      return;
    }

    if (!options?.silent) {
      this.pins.set(channelId, {
        channelId,
        messages: existing?.messages ?? [],
        loaded: existing?.loaded ?? false,
        loading: true,
        error: null,
      });
      this.notifyPins(channelId);
    }

    const promise = (
      rpc.call("pins.list", { channelId }, { pageLoad: true }) as Promise<{
        messages: MessageSummary[];
      }>
    )
      .then((res) => {
        if (this.hasLostAccess(channelId)) return;

        this.pins.set(channelId, {
          channelId,
          messages: res.messages,
          loaded: true,
          loading: false,
          error: null,
        });
        this.notifyPins(channelId);
      })
      .catch((err: unknown) => {
        if (this.hasLostAccess(channelId)) return;

        this.pins.set(channelId, {
          channelId,
          messages: existing?.messages ?? [],
          loaded: existing?.loaded ?? false,
          loading: false,
          error:
            err instanceof Error
              ? err.message
              : "Could not load pinned messages",
        });
        this.notifyPins(channelId);
      })
      .finally(() => {
        this.inFlightPinLoads.delete(channelId);
      });

    this.inFlightPinLoads.set(channelId, promise);
    await promise;
  }

  prefetchPins(rpc: TeamChatRpcClient, channelId: string): void {
    const existing = this.pins.get(channelId);

    if (existing?.loaded || this.inFlightPinLoads.has(channelId)) return;
    void this.loadPins(rpc, channelId, { silent: true });
  }

  getThreadState(rootMessageId: string): ThreadPaneState {
    let entry = this.threads.get(rootMessageId);

    if (!entry) {
      const seededRoot = this.findMessageInAnyChannel(rootMessageId) ?? null;
      const bootstrap = this.getBootstrapSnapshot();

      const ch = seededRoot
        ? (bootstrap?.channels.find((c) => c.id === seededRoot.channelId) ??
          bootstrap?.archivedChannels?.find(
            (c) => c.id === seededRoot.channelId,
          ))
        : undefined;

      entry = {
        rootMessageId,
        rootMessage: seededRoot,
        replies: [],
        channelId: seededRoot?.channelId ?? "",
        channelName: ch?.name ?? "Thread",
        channelKind: ch?.kind ?? "public",
        loaded: false,
        loading: seededRoot === null,
        error: null,
      };
      this.threads.set(rootMessageId, entry);
    }

    return entry;
  }

  private findMessageInThread(
    rootMessageId: string,
    messageId: string,
  ): MessageSummary | undefined {
    const entry = this.threads.get(rootMessageId);

    if (!entry) return undefined;

    if (entry.rootMessage?.id === messageId) return entry.rootMessage;

    return entry.replies.find((r) => r.id === messageId);
  }

  private setThreadState(
    rootMessageId: string,
    updater: (prev: ThreadPaneState) => ThreadPaneState,
  ): void {
    const prev = this.getThreadState(rootMessageId);
    const next = updater(prev);
    this.threads.set(rootMessageId, next);
    this.notifyThread(rootMessageId);
  }

  async loadThread(
    rpc: TeamChatRpcClient,
    rootMessageId: string,
    options?: { silent?: boolean; force?: boolean },
  ): Promise<void> {
    if (!rootMessageId) return;
    const current = this.getThreadState(rootMessageId);

    if (current.loaded && !options?.force) {
      return;
    }

    const inFlight = this.inFlightThreadLoads.get(rootMessageId);

    if (inFlight) {
      if (options?.force) {
        this.threadReloadQueued.add(rootMessageId);
      }

      await inFlight;

      return;
    }

    const startedGen = this.threadMutationGen.get(rootMessageId) ?? 0;

    if (!options?.silent && !current.loaded) {
      this.setThreadState(rootMessageId, (prev) => ({
        ...prev,
        loading: true,
        error: null,
      }));
    }

    const loadPromise = (async () => {
      try {
        const res = (await rpc.call(
          "messages.getThread",
          {
            rootMessageId,
          },
          { pageLoad: true },
        )) as {
          rootMessage: MessageSummary;
          replies: MessageSummary[];
          channelId: string;
          channelName: string;
          channelKind: ChannelKind;
        };

        if (this.hasLostAccess(res.channelId)) return;

        const muts = this.threadInFlightMutations.get(rootMessageId) ?? 0;
        const curGen = this.threadMutationGen.get(rootMessageId) ?? 0;

        this.setThreadState(rootMessageId, (prev) => ({
          ...prev,
          ...(muts === 0 && curGen === startedGen
            ? {
                rootMessage: res.rootMessage,
                replies: res.replies,
              }
            : {}),
          channelId: res.channelId,
          channelName: res.channelName,
          channelKind: res.channelKind,
          loaded: true,
          loading: false,
          error: null,
        }));

        if (!options?.silent) {
          this.markThreadReadInStore(rootMessageId);
        }
      } catch (err) {
        this.setThreadState(rootMessageId, (prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : "Could not load thread",
        }));
      } finally {
        this.inFlightThreadLoads.delete(rootMessageId);

        if (this.threadReloadQueued.has(rootMessageId)) {
          this.threadReloadQueued.delete(rootMessageId);
          void this.loadThread(rpc, rootMessageId, {
            silent: true,
            force: true,
          });
        }
      }
    })();

    this.inFlightThreadLoads.set(rootMessageId, loadPromise);
    await loadPromise;
  }

  prefetchThread(rpc: TeamChatRpcClient, rootMessageId: string): void {
    const entry = this.threads.get(rootMessageId);

    if (entry?.loaded || this.inFlightThreadLoads.has(rootMessageId)) return;
    void this.loadThread(rpc, rootMessageId, { silent: true });
  }

  private markThreadReadInStore(rootMessageId: string): void {
    if (!this.myThreadsState.loaded) return;
    let decremented = 0;

    const nextThreads = this.myThreadsState.threads.map((entry) => {
      if (entry.rootMessage.id !== rootMessageId || entry.unreadCount === 0) {
        return entry;
      }

      decremented += entry.unreadCount;

      return {
        ...entry,
        unreadCount: 0,
        lastReadSeq: entry.latestReplySeq,
      };
    });

    if (decremented > 0) {
      this.myThreadsState = { ...this.myThreadsState, threads: nextThreads };
      this.notifyMyThreads();
      this.patchBootstrap((current) => ({
        ...current,
        totalThreadUnreadCount: Math.max(
          0,
          current.totalThreadUnreadCount - decremented,
        ),
      }));
    }
  }

  async sendThreadReply(
    rpc: TeamChatRpcClient,
    args: {
      rootMessageId: string;
      channelId: string;
      body: string;
      attachmentIds: string[];
      attachments?: AttachmentSummary[];
      resolveAttachments?: () => Promise<AttachmentSummary[]>;
      broadcastToChannel?: boolean;
      currentUserId: string;
    },
  ): Promise<void> {
    const threadState = this.getThreadState(args.rootMessageId);
    const prevRoot = threadState.rootMessage;

    if (!prevRoot) return;

    const gen = this.bumpThreadMutation(args.rootMessageId, 1);
    const tempId = `optimistic_reply_${gen}_${Date.now()}`;
    const now = Date.now();
    const initialChannelId = this.getResolvedChannelId(args.channelId);

    const optimisticReply: MessageSummary = {
      id: tempId,
      channelId: initialChannelId,
      seq: (threadState.replies.at(-1)?.seq ?? prevRoot.seq) + 1,
      parentMessageId: prevRoot.id,
      broadcastToChannel: Boolean(args.broadcastToChannel),
      authorUserId: args.currentUserId,
      body: args.body,
      createdAt: now,
      editedAt: null,
      deletedAt: null,
      reactions: [],
      attachments: args.attachments ?? [],
      replyCount: 0,
      latestReplyAt: null,
      replyParticipantUserIds: [],
      mentionUserIds: [],
      mentionsChannel: false,
    };

    const nextRootSummary: MessageSummary = {
      ...prevRoot,
      replyCount: prevRoot.replyCount + 1,
      latestReplyAt: now,
      replyParticipantUserIds: prevRoot.replyParticipantUserIds.includes(
        args.currentUserId,
      )
        ? prevRoot.replyParticipantUserIds
        : [...prevRoot.replyParticipantUserIds, args.currentUserId],
    };

    this.setThreadState(args.rootMessageId, (prev) => ({
      ...prev,
      rootMessage: nextRootSummary,
      replies: [...prev.replies, optimisticReply],
    }));

    this.patchMessageEverywhere(prevRoot.id, (msg) => ({
      ...msg,
      replyCount: msg.replyCount + 1,
      latestReplyAt: now,
      replyParticipantUserIds: msg.replyParticipantUserIds.includes(
        args.currentUserId,
      )
        ? msg.replyParticipantUserIds
        : [...msg.replyParticipantUserIds, args.currentUserId],
    }));

    this.pendingThreadReplies.push({
      tempId,
      rootMessageId: prevRoot.id,
      authorUserId: args.currentUserId,
      body: args.body,
    });

    this.searchCache.clear();

    try {
      const resolvedChannelId = await this.resolveEffectiveChannelId(
        args.channelId,
      );

      let finalAttachments = args.attachments;
      let finalAttachmentIds = args.attachmentIds;

      if (args.resolveAttachments) {
        finalAttachments = await args.resolveAttachments();
        finalAttachmentIds = finalAttachments.map((a) => a.id);

        this.setThreadState(args.rootMessageId, (prev) => ({
          ...prev,
          replies: prev.replies.map((entry) =>
            entry.id === tempId
              ? { ...entry, attachments: finalAttachments! }
              : entry,
          ),
        }));
      }

      const { message } = (await rpc.call("messages.send", {
        channelId: resolvedChannelId,
        body: args.body,
        parentMessageId: prevRoot.id,
        broadcastToChannel: args.broadcastToChannel,
        attachmentIds: finalAttachmentIds,
      })) as { message: MessageSummary };

      const targetChannelId = this.getResolvedChannelId(resolvedChannelId);

      this.recordRealtimeMsgId(message.id);
      this.pendingThreadReplies = this.pendingThreadReplies.filter(
        (entry) => entry.tempId !== tempId,
      );

      this.setThreadState(args.rootMessageId, (prev) => {
        const hasReal = prev.replies.some((entry) => entry.id === message.id);

        if (hasReal) {
          return {
            ...prev,
            replies: prev.replies.filter((entry) => entry.id !== tempId),
          };
        }

        return {
          ...prev,
          replies: prev.replies.map((entry) =>
            entry.id === tempId ? message : entry,
          ),
        };
      });

      if (message.broadcastToChannel) {
        const chEntry = this.channels.get(targetChannelId);

        if (chEntry?.loaded) {
          this.setChannelState(targetChannelId, (prev) => ({
            ...prev,
            messages: upsertChannelMessage(prev.messages, message),
          }));
        }
      }
    } catch (err) {
      this.pendingThreadReplies = this.pendingThreadReplies.filter(
        (entry) => entry.tempId !== tempId,
      );
      this.setThreadState(args.rootMessageId, (prev) => ({
        ...prev,
        replies: prev.replies.filter((entry) => entry.id !== tempId),
        rootMessage: prev.rootMessage
          ? {
              ...prev.rootMessage,
              replyCount: prevRoot.replyCount,
              latestReplyAt: prevRoot.latestReplyAt,
              replyParticipantUserIds: prevRoot.replyParticipantUserIds,
            }
          : prev.rootMessage,
      }));
      this.patchMessageEverywhere(prevRoot.id, () => prevRoot);
      throw err;
    } finally {
      this.bumpThreadMutation(args.rootMessageId, -1);
    }
  }

  getMyThreadsState(): MyThreadsCacheState {
    return this.myThreadsState;
  }

  async loadMyThreads(
    rpc: TeamChatRpcClient,
    options?: { silent?: boolean; force?: boolean },
  ): Promise<void> {
    if (this.myThreadsState.loaded && !options?.force) {
      return;
    }

    if (this.inFlightMyThreads) {
      if (options?.force) {
        this.myThreadsReloadQueued = true;
      }

      await this.inFlightMyThreads;

      return;
    }

    if (!options?.silent && !this.myThreadsState.loaded) {
      this.myThreadsState = {
        ...this.myThreadsState,
        loading: true,
        error: null,
      };
      this.notifyMyThreads();
    }

    const promise = (async () => {
      try {
        const res = (await rpc.call(
          "threads.listMine",
          { limit: 40 },
          { pageLoad: true },
        )) as {
          threads: ThreadEntry[];
          totalThreadUnreadCount: number;
        };

        this.myThreadsState = {
          threads: res.threads,
          loaded: true,
          loading: false,
          error: null,
        };
        this.notifyMyThreads();

        this.patchBootstrap((current) =>
          current.totalThreadUnreadCount === res.totalThreadUnreadCount
            ? current
            : {
                ...current,
                totalThreadUnreadCount: res.totalThreadUnreadCount,
              },
        );
      } catch (err) {
        this.myThreadsState = {
          ...this.myThreadsState,
          loading: false,
          error: err instanceof Error ? err.message : "Could not load threads",
        };
        this.notifyMyThreads();
      } finally {
        this.inFlightMyThreads = null;

        if (this.myThreadsReloadQueued) {
          this.myThreadsReloadQueued = false;
          void this.loadMyThreads(rpc, { silent: true, force: true });
        }
      }
    })();

    this.inFlightMyThreads = promise;
    await promise;
  }

  prefetchMyThreads(rpc: TeamChatRpcClient): void {
    if (this.myThreadsState.loaded || this.inFlightMyThreads !== null) return;
    void this.loadMyThreads(rpc, { silent: true });
  }

  getSlackImportState() {
    return this.slackImportState;
  }

  setSlackImportState(
    next: {
      job: SlackImportJob | null;
      identities: SlackIdentitySummary[];
      skippedFilesCount: number;
      freeDiskBytes: number;
      maxAllowedBudgetBytes: number;
    } | null,
  ): void {
    this.slackImportState = next;
    this.notifySlackImport();
  }

  prefetchSlackImportState(rpc: TeamChatRpcClient): void {
    const isOwner = this.getBootstrapSnapshot()?.currentUserRole === "owner";

    if (
      !isOwner ||
      this.slackImportState !== null ||
      this.inFlightSlackImportLoad
    ) {
      return;
    }

    const promise = (async () => {
      try {
        const state = (await rpc.call("slackImport.getState", {})) as {
          job: SlackImportJob | null;
          identities: SlackIdentitySummary[];
          skippedFilesCount: number;
          freeDiskBytes: number;
          maxAllowedBudgetBytes: number;
        };

        this.setSlackImportState({
          job: state.job,
          identities: state.identities,
          skippedFilesCount: state.skippedFilesCount,
          freeDiskBytes: state.freeDiskBytes,
          maxAllowedBudgetBytes: state.maxAllowedBudgetBytes,
        });
      } catch {
        return;
      } finally {
        this.inFlightSlackImportLoad = null;
      }
    })();

    this.inFlightSlackImportLoad = promise;
  }

  searchLocalCachedMessages(args: {
    query: string;
    channelId?: string | null;
    includeArchived: boolean;
    hasFile: boolean;
    onlyPinned: boolean;
    threadsOnly?: boolean;
    limit?: number;
  }): SearchResultItem[] {
    const tokens = args.query
      .trim()
      .toLowerCase()
      .split(/\s+/u)
      .filter(Boolean);

    if (tokens.length === 0) return [];
    const { channelsById, profilesById } = this.getDerivedIndexes();
    const currentUserId = this.getBootstrapSnapshot()?.currentUserId;
    const matches: SearchResultItem[] = [];
    const limit = args.limit ?? 25;

    for (const entry of this.channels.values()) {
      if (args.channelId && entry.channelId !== args.channelId) continue;
      const ch = channelsById.get(entry.channelId);

      if (!ch?.isMember || (!args.includeArchived && ch.archivedAt)) continue;

      for (const msg of entry.messages) {
        if (msg.deletedAt !== null) continue;

        if (args.onlyPinned && !msg.pinned) continue;

        if (args.hasFile && msg.attachments.length === 0) continue;

        if (
          args.threadsOnly &&
          msg.parentMessageId === null &&
          msg.replyCount === 0
        ) {
          continue;
        }

        const lowerBody = msg.body.toLowerCase();
        const lowerFiles = msg.attachments.map((a) => a.fileName.toLowerCase());

        const allMatch = tokens.every(
          (t) => lowerBody.includes(t) || lowerFiles.some((f) => f.includes(t)),
        );

        if (!allMatch) continue;

        const channelName = ch
          ? channelDisplayName(ch, profilesById, currentUserId)
          : entry.channelId;

        matches.push({
          message: msg,
          channelName,
          channelKind: ch?.kind ?? "public",
          snippet: msg.body.slice(0, 160) || "(attachment)",
        });
      }
    }

    matches.sort((a, b) => b.message.createdAt - a.message.createdAt);

    return matches.slice(0, limit);
  }

  getCachedSearchResults(key: string): SearchResultItem[] | undefined {
    const results = this.searchCache.get(key);

    return results?.some((item) => this.hasLostAccess(item.message.channelId))
      ? undefined
      : results;
  }

  setCachedSearchResults(key: string, results: SearchResultItem[]): void {
    if (results.some((item) => this.hasLostAccess(item.message.channelId)))
      return;

    if (this.searchCache.size >= 40) {
      const oldest = this.searchCache.keys().next().value;

      if (oldest !== undefined) this.searchCache.delete(oldest);
    }

    this.searchCache.set(key, results);
  }

  addBookmarkLocally(channelId: string, bookmark: ChannelBookmark): void {
    this.patchBootstrap((current) => ({
      ...current,
      channels: current.channels.map((ch) =>
        ch.id === channelId
          ? { ...ch, bookmarks: [...(ch.bookmarks ?? []), bookmark] }
          : ch,
      ),
    }));
  }

  applyRealtimeEvent(
    event: ChatRealtimeEvent,
    rpc?: TeamChatRpcClient,
  ): {
    needsBootstrapRefresh: boolean;
    needsActiveChannelRefresh: boolean;
    needsActiveThreadRefresh: boolean;
  } {
    const bootstrap = this.getBootstrapSnapshot();
    const viewerUserId = bootstrap?.currentUserId ?? "local-owner";

    if (event.type === "read.updated") {
      if (event.rootMessageId && typeof event.lastReadSeq === "number") {
        this.markThreadReadInStore(event.rootMessageId);
      } else if (event.channelId && typeof event.lastReadSeq === "number") {
        const readSeq = event.lastReadSeq;
        this.patchBootstrap((current) =>
          recomputeBootstrapUnreadTotals({
            ...current,
            channels: current.channels.map((ch) =>
              ch.id === event.channelId
                ? {
                    ...ch,
                    lastReadSeq: Math.max(ch.lastReadSeq, readSeq),
                    unreadCount: 0,
                    mentionUnreadCount: 0,
                  }
                : ch,
            ),
          }),
        );
      }

      return {
        needsBootstrapRefresh: typeof event.lastReadSeq !== "number",
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (event.type === "message.created") {
      this.searchCache.clear();

      if (event.message) {
        if (this.appliedRealtimeMsgIds.has(event.message.id)) {
          return {
            needsBootstrapRefresh: false,
            needsActiveChannelRefresh: false,
            needsActiveThreadRefresh: false,
          };
        }

        const msg = normalizeMessageForViewer(event.message, viewerUserId);
        this.recordRealtimeMsgId(msg.id);

        if (msg.parentMessageId === null || msg.broadcastToChannel) {
          const pendingIdx = this.pendingChannelSends.findIndex(
            (p) =>
              p.channelId === msg.channelId &&
              p.authorUserId === msg.authorUserId &&
              p.body === msg.body,
          );

          let matchedPendingChannelTempId: string | null = null;

          if (pendingIdx !== -1) {
            matchedPendingChannelTempId =
              this.pendingChannelSends[pendingIdx]!.tempId;
            this.pendingChannelSends = this.pendingChannelSends.filter(
              (p) => p.tempId !== matchedPendingChannelTempId,
            );
          }

          const entry = this.channels.get(msg.channelId);

          if (entry?.loaded) {
            if (matchedPendingChannelTempId !== null) {
              this.setChannelState(msg.channelId, (prev) => ({
                ...prev,
                messages: prev.messages.some((m) => m.id === msg.id)
                  ? prev.messages.filter(
                      (m) => m.id !== matchedPendingChannelTempId,
                    )
                  : prev.messages.map((m) =>
                      m.id === matchedPendingChannelTempId ? msg : m,
                    ),
              }));
            } else {
              this.setChannelState(msg.channelId, (prev) => ({
                ...prev,
                messages: upsertChannelMessage(prev.messages, msg),
              }));
            }
          }

          const isViewingThisChannel =
            this.activeViewedChannelId === msg.channelId;

          const isFromOther = msg.authorUserId !== viewerUserId;

          const isMention =
            msg.mentionsChannel || msg.mentionUserIds.includes(viewerUserId);

          if (isViewingThisChannel && isFromOther && rpc) {
            this.markChannelRead(rpc, msg.channelId, msg.seq);
          }

          this.patchBootstrap((current) =>
            recomputeBootstrapUnreadTotals({
              ...current,
              channels: current.channels.map((ch) => {
                if (ch.id !== msg.channelId) return ch;
                const nextLatest = Math.max(ch.latestSeq, msg.seq);

                if (!isFromOther) {
                  return {
                    ...ch,
                    latestSeq: nextLatest,
                    lastReadSeq: Math.max(ch.lastReadSeq, msg.seq),
                  };
                }

                if (isViewingThisChannel) {
                  return {
                    ...ch,
                    latestSeq: nextLatest,
                    lastReadSeq: rpc
                      ? ch.lastReadSeq
                      : Math.max(ch.lastReadSeq, msg.seq),
                    unreadCount: 0,
                    mentionUnreadCount: 0,
                  };
                }

                return {
                  ...ch,
                  latestSeq: nextLatest,
                  unreadCount: ch.unreadCount + 1,
                  mentionUnreadCount:
                    ch.kind === "dm"
                      ? ch.unreadCount + 1
                      : ch.mentionUnreadCount + (isMention ? 1 : 0),
                };
              }),
            }),
          );
        }

        if (msg.parentMessageId !== null) {
          const rootId = msg.parentMessageId;

          const pendingThreadIdx = this.pendingThreadReplies.findIndex(
            (p) =>
              p.rootMessageId === rootId &&
              p.authorUserId === msg.authorUserId &&
              p.body === msg.body,
          );

          let matchedPendingThreadTempId: string | null = null;

          if (pendingThreadIdx !== -1) {
            matchedPendingThreadTempId =
              this.pendingThreadReplies[pendingThreadIdx]!.tempId;
            this.pendingThreadReplies = this.pendingThreadReplies.filter(
              (p) => p.tempId !== matchedPendingThreadTempId,
            );
          }

          if (matchedPendingThreadTempId === null) {
            this.patchMessageEverywhere(rootId, (root) => ({
              ...root,
              replyCount: root.replyCount + 1,
              latestReplyAt: msg.createdAt,
              replyParticipantUserIds: root.replyParticipantUserIds.includes(
                msg.authorUserId,
              )
                ? root.replyParticipantUserIds
                : [...root.replyParticipantUserIds, msg.authorUserId],
            }));
          }

          const threadEntry = this.threads.get(rootId);

          if (threadEntry?.loaded) {
            if (matchedPendingThreadTempId !== null) {
              this.setThreadState(rootId, (prev) => ({
                ...prev,
                replies: prev.replies.some((r) => r.id === msg.id)
                  ? prev.replies.filter(
                      (r) => r.id !== matchedPendingThreadTempId,
                    )
                  : prev.replies.map((r) =>
                      r.id === matchedPendingThreadTempId ? msg : r,
                    ),
              }));
            } else {
              this.setThreadState(rootId, (prev) => ({
                ...prev,
                replies: upsertChannelMessage(prev.replies, msg),
              }));
            }
          }

          if (
            matchedPendingThreadTempId === null &&
            msg.authorUserId !== viewerUserId &&
            this.activeViewedThreadId !== rootId &&
            (this.myThreadsState.threads.some(
              (t) => t.rootMessage.id === rootId,
            ) ||
              msg.mentionUserIds.includes(viewerUserId))
          ) {
            this.patchBootstrap((current) => ({
              ...current,
              totalThreadUnreadCount: current.totalThreadUnreadCount + 1,
            }));
          }

          if (this.myThreadsState.loaded) {
            this.myThreadsState = {
              ...this.myThreadsState,
              threads: this.myThreadsState.threads.map((t) =>
                t.rootMessage.id === rootId
                  ? {
                      ...t,
                      latestReplySeq: Math.max(t.latestReplySeq, msg.seq),
                      unreadCount:
                        matchedPendingThreadTempId === null &&
                        msg.authorUserId !== viewerUserId &&
                        this.activeViewedThreadId !== rootId
                          ? t.unreadCount + 1
                          : t.unreadCount,
                      replies: upsertChannelMessage(t.replies, msg),
                    }
                  : t,
              ),
            };
            this.notifyMyThreads();
          }
        }

        return {
          needsBootstrapRefresh: false,
          needsActiveChannelRefresh: false,
          needsActiveThreadRefresh: false,
        };
      }

      return {
        needsBootstrapRefresh: true,
        needsActiveChannelRefresh: true,
        needsActiveThreadRefresh: true,
      };
    }

    if (
      (event.type === "message.updated" || event.type === "message.deleted") &&
      event.message
    ) {
      this.searchCache.clear();
      const normalized = normalizeMessageForViewer(event.message, viewerUserId);
      this.patchMessageEverywhere(normalized.id, () => normalized);

      return {
        needsBootstrapRefresh: false,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (
      event.type === "reaction.updated" &&
      event.messageId &&
      Array.isArray(event.reactions)
    ) {
      const normalizedReactions = normalizeReactionsForViewer(
        event.reactions,
        viewerUserId,
      );

      this.patchMessageEverywhere(event.messageId, (msg) => ({
        ...msg,
        reactions: normalizedReactions,
      }));

      return {
        needsBootstrapRefresh: false,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (
      event.type === "pin.updated" &&
      event.messageId &&
      event.channelId &&
      event.message &&
      typeof event.pinned === "boolean"
    ) {
      const normalized = normalizeMessageForViewer(event.message, viewerUserId);
      const prevMsg = this.findMessageAnywhere(event.messageId);
      const wasPinned = prevMsg?.pinned === true;

      this.patchMessageEverywhere(normalized.id, () => ({
        ...normalized,
        pinned: event.pinned,
      }));

      const pinEntry = this.pins.get(event.channelId);

      if (pinEntry?.loaded) {
        this.pins.set(event.channelId, {
          ...pinEntry,
          messages: event.pinned
            ? [
                { ...normalized, pinned: true },
                ...pinEntry.messages.filter((m) => m.id !== normalized.id),
              ]
            : pinEntry.messages.filter((m) => m.id !== normalized.id),
        });
        this.notifyPins(event.channelId);
      }

      if (wasPinned !== event.pinned) {
        const delta = event.pinned ? 1 : -1;
        this.patchBootstrap((current) => ({
          ...current,
          channels: current.channels.map((ch) =>
            ch.id === event.channelId
              ? {
                  ...ch,
                  pinnedCount: Math.max(0, (ch.pinnedCount ?? 0) + delta),
                }
              : ch,
          ),
        }));
      }

      return {
        needsBootstrapRefresh: false,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (event.type === "channel.updated" && event.channel) {
      const incoming = event.channel;

      this.patchBootstrap((current) => {
        const mergeChannel = (existing: ChannelSummary): ChannelSummary => ({
          ...existing,
          name: incoming.name,
          slug: incoming.slug,
          topic: incoming.topic,
          description: incoming.description,
          archivedAt: incoming.archivedAt,
          updatedAt: incoming.updatedAt,
          memberUserIds: incoming.memberUserIds,
          isMember: incoming.memberUserIds.includes(current.currentUserId),
          audienceLocked: incoming.audienceLocked,
          isGroupDm: incoming.isGroupDm,
          pinnedCount: incoming.pinnedCount,
          bookmarks: incoming.bookmarks,
        });

        const existsActive = current.channels.some((c) => c.id === incoming.id);

        const existsArchived = (current.archivedChannels ?? []).some(
          (c) => c.id === incoming.id,
        );

        let nextActive = current.channels;
        let nextArchived = current.archivedChannels ?? [];

        if (incoming.archivedAt === null) {
          if (existsActive) {
            nextActive = nextActive.map((c) =>
              c.id === incoming.id ? mergeChannel(c) : c,
            );
          } else if (existsArchived) {
            const moved = nextArchived.find((c) => c.id === incoming.id)!;
            nextArchived = nextArchived.filter((c) => c.id !== incoming.id);
            nextActive = [...nextActive, mergeChannel(moved)];
          } else {
            nextActive = [
              ...nextActive,
              {
                ...incoming,
                isMember: incoming.memberUserIds.includes(
                  current.currentUserId,
                ),
                muted: false,
                lastReadSeq: 0,
                unreadCount: 0,
                mentionUnreadCount: 0,
                dmPeerUserId:
                  incoming.kind === "dm" && !incoming.isGroupDm
                    ? (incoming.memberUserIds.find(
                        (id) => id !== current.currentUserId,
                      ) ?? current.currentUserId)
                    : null,
              },
            ];
          }
        } else {
          if (existsActive) {
            const moved = nextActive.find((c) => c.id === incoming.id)!;
            nextActive = nextActive.filter((c) => c.id !== incoming.id);
            nextArchived = [...nextArchived, mergeChannel(moved)];
          } else if (existsArchived) {
            nextArchived = nextArchived.map((c) =>
              c.id === incoming.id ? mergeChannel(c) : c,
            );
          }
        }

        return recomputeBootstrapUnreadTotals({
          ...current,
          channels: nextActive,
          archivedChannels: nextArchived,
        });
      });

      return {
        needsBootstrapRefresh: false,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (
      event.type === "channel.updated" &&
      event.channelId &&
      event.archivedAt !== undefined
    ) {
      this.patchBootstrap((current) => {
        const archivedAt = event.archivedAt ?? null;

        if (archivedAt !== null) {
          const target = current.channels.find((c) => c.id === event.channelId);

          if (!target) return current;

          return recomputeBootstrapUnreadTotals({
            ...current,
            channels: current.channels.filter((c) => c.id !== event.channelId),
            archivedChannels: [
              ...(current.archivedChannels ?? []),
              { ...target, archivedAt },
            ],
          });
        }

        const target = (current.archivedChannels ?? []).find(
          (c) => c.id === event.channelId,
        );

        if (!target) return current;

        return recomputeBootstrapUnreadTotals({
          ...current,
          channels: [...current.channels, { ...target, archivedAt: null }],
          archivedChannels: (current.archivedChannels ?? []).filter(
            (c) => c.id !== event.channelId,
          ),
        });
      });

      return {
        needsBootstrapRefresh: false,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (event.type === "attention.updated") {
      return {
        needsBootstrapRefresh: true,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: true,
      };
    }

    if (event.type === "channel.updated") {
      return {
        needsBootstrapRefresh: true,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (event.type === "import.progress" || event.type === "presence") {
      return {
        needsBootstrapRefresh: false,
        needsActiveChannelRefresh: false,
        needsActiveThreadRefresh: false,
      };
    }

    if (event.type === "reconcile") {
      return {
        needsBootstrapRefresh: true,
        needsActiveChannelRefresh: true,
        needsActiveThreadRefresh: true,
      };
    }

    return {
      needsBootstrapRefresh: true,
      needsActiveChannelRefresh: true,
      needsActiveThreadRefresh: true,
    };
  }
}

const storesByRpc = new WeakMap<object, ChatStore>();

let sharedProductionStore: ChatStore | null = null;

function isTestRuntime(): boolean {
  return (
    "__vitest_worker__" in globalThis ||
    (typeof process !== "undefined" && Boolean(process.env?.VITEST))
  );
}

export function getChatStore(rpc: object): ChatStore {
  if (isTestRuntime()) {
    let store = storesByRpc.get(rpc);

    if (store === undefined) {
      store = new ChatStore();
      storesByRpc.set(rpc, store);
    }

    return store;
  }

  if (sharedProductionStore === null) {
    sharedProductionStore = new ChatStore();
  }

  return sharedProductionStore;
}

export function useChannelMessages(
  rpc: object,
  channelId: string,
): ChannelMessagesState {
  const store = getChatStore(rpc);

  const subscribe = useCallback(
    (listener: () => void) => store.subscribeChannel(channelId, listener),
    [store, channelId],
  );

  const getSnapshot = useCallback(
    () => store.getChannelState(channelId),
    [store, channelId],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useThreadData(
  rpc: object,
  rootMessageId: string,
): ThreadPaneState {
  const store = getChatStore(rpc);

  const subscribe = useCallback(
    (listener: () => void) => store.subscribeThread(rootMessageId, listener),
    [store, rootMessageId],
  );

  const getSnapshot = useCallback(
    () => store.getThreadState(rootMessageId),
    [store, rootMessageId],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useChannelPins(rpc: object, channelId: string): PinsCacheState {
  const store = getChatStore(rpc);

  const subscribe = useCallback(
    (listener: () => void) => store.subscribePins(channelId, listener),
    [store, channelId],
  );

  const getSnapshot = useCallback(
    () => store.getPinsState(channelId),
    [store, channelId],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useMyThreads(rpc: object): MyThreadsCacheState {
  const store = getChatStore(rpc);

  const getSnapshot = useCallback(() => store.getMyThreadsState(), [store]);

  return useSyncExternalStore(
    store.subscribeMyThreads,
    getSnapshot,
    getSnapshot,
  );
}
