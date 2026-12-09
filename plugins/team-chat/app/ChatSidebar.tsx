import { memo, useCallback, useMemo, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  experimental_useScope,
  useRpc,
  type ExperimentalPluginNavPanelSidebarProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DISCLOSURE_CHEVRON_TRANSITION } from "@/components/ui/motion";
import {
  ResourceContextMenu,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import type { teamChatRpcContract } from "../contract";
import { ProfileAvatar } from "./ChannelTimeline";
import { ChannelProjectField } from "./ChannelProjectField";
import { ChannelPaneButton } from "./ChannelPaneButton";
import { WELL_INSET_CLASS } from "./depth";
import { channelsForProject } from "./channel-project";
import { GENERAL_CHANNEL_ID, type ChannelSummary } from "../contract-shared";
import { toggleStarredChannel, useStarredChannelIds } from "./starred";
import {
  beginBootstrapOptimistic,
  getChatStore,
  recomputeBootstrapUnreadTotals,
  useOnlineUserIds,
  useTeamChatBootstrap,
  useTeamMeResource,
} from "./state";
import {
  buildChannelSubPath,
  channelDisplayName,
  parseTeamChatSubPath,
} from "./types";

function sortedMemberSignature(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join("|");
}

function conversationRowClass(
  active: boolean,
  hasUnread: boolean,
  muted: boolean,
): string {
  if (active) return "bg-state-active font-medium text-foreground";

  if (hasUnread) return "font-semibold text-foreground hover:bg-state-hover";

  if (muted) {
    return "text-subtle-foreground hover:bg-state-hover hover:text-foreground";
  }

  return "text-muted-foreground hover:bg-state-hover hover:text-foreground";
}

const ChatSidebarInner = memo(function ChatSidebarInner({
  subPath,
  onNavigate,
}: ExperimentalPluginNavPanelSidebarProps) {
  const navigate = experimental_useAppNavigate();
  const { projectId } = experimental_useScope();
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getChatStore(rpc);
  const bootstrapState = useTeamChatBootstrap();
  const teamMeState = useTeamMeResource();
  const bootstrap = bootstrapState.data;
  const teamMe = teamMeState.data;
  const route = parseTeamChatSubPath(subPath);

  const onlineUserIds = useOnlineUserIds(bootstrap?.onlineUserIds ?? []);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);

  const [createOpen, setCreateOpen] = useState(false);
  const [newProjectId, setNewProjectId] = useState<string | null>(projectId);
  const [otherChannelsOpen, setOtherChannelsOpen] = useState(false);
  const [dmOpen, setDmOpen] = useState(false);

  const [selectedGroupDmMembers, setSelectedGroupDmMembers] = useState<
    string[]
  >([]);

  const [newName, setNewName] = useState("");
  const [newTopic, setNewTopic] = useState("");
  const [newKind, setNewKind] = useState<"public" | "private">("public");
  const [memberFilter, setMemberFilter] = useState("");
  const [dmFilter, setDmFilter] = useState("");

  const [selectedPrivateMembers, setSelectedPrivateMembers] = useState<
    string[]
  >([]);

  const [dismissedMachineCard, setDismissedMachineCard] = useState(() => {
    try {
      return (
        window.localStorage.getItem("team-chat:dismiss-add-machine") === "1"
      );
    } catch {
      return false;
    }
  });

  const [sidebarError, setSidebarError] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [starredCollapsed, setStarredCollapsed] = useState(false);
  const [channelsCollapsed, setChannelsCollapsed] = useState(false);
  const [dmsCollapsed, setDmsCollapsed] = useState(false);
  const starredChannelIds = useStarredChannelIds();

  const { profilesById, channelsById, regularChannels, dmChannels, teammates } =
    bootstrapState.derived;

  const currentUserId = bootstrap?.currentUserId;

  const archivedChannels = useMemo(
    () => bootstrap?.archivedChannels ?? [],
    [bootstrap?.archivedChannels],
  );

  const normalizedFilter = filterQuery.trim().toLowerCase();
  const isFiltering = normalizedFilter.length > 0;

  const matchesConversation = useCallback(
    (channel: ChannelSummary): boolean => {
      if (!normalizedFilter) return true;

      const label = channelDisplayName(
        channel,
        profilesById,
        currentUserId,
      ).toLowerCase();

      if (label.includes(normalizedFilter)) return true;

      if ((channel.name ?? "").toLowerCase().includes(normalizedFilter)) {
        return true;
      }

      if ((channel.slug ?? "").toLowerCase().includes(normalizedFilter)) {
        return true;
      }

      if ((channel.topic ?? "").toLowerCase().includes(normalizedFilter)) {
        return true;
      }

      if (channel.kind === "dm") {
        const peerIds = channel.memberUserIds.filter(
          (uid) => uid !== currentUserId,
        );

        const idsToCheck =
          peerIds.length > 0
            ? peerIds
            : channel.dmPeerUserId
              ? [channel.dmPeerUserId]
              : channel.memberUserIds;

        for (const uid of idsToCheck) {
          const handle = profilesById.get(uid)?.handle.toLowerCase();

          if (handle && handle.includes(normalizedFilter)) {
            return true;
          }
        }
      }

      return false;
    },
    [currentUserId, normalizedFilter, profilesById],
  );

  const scopedChannels = useMemo(
    () => channelsForProject(regularChannels, projectId),
    [regularChannels, projectId],
  );

  const filteredMatchingChannels = useMemo(
    () =>
      isFiltering
        ? scopedChannels.matching.filter(matchesConversation)
        : scopedChannels.matching,
    [isFiltering, matchesConversation, scopedChannels.matching],
  );

  const filteredOtherChannels = useMemo(
    () =>
      isFiltering
        ? scopedChannels.other.filter(matchesConversation)
        : scopedChannels.other,
    [isFiltering, matchesConversation, scopedChannels.other],
  );

  const channelRows: Array<ChannelSummary | "other"> = [
    ...filteredMatchingChannels,
    ...(filteredOtherChannels.length > 0 ? ["other" as const] : []),
    ...(isFiltering || otherChannelsOpen ? filteredOtherChannels : []),
  ];

  const visibleDmChannels = useMemo(
    () => (isFiltering ? dmChannels.filter(matchesConversation) : dmChannels),
    [dmChannels, isFiltering, matchesConversation],
  );

  const visibleArchivedChannels = useMemo(
    () =>
      isFiltering
        ? archivedChannels.filter(matchesConversation)
        : archivedChannels,
    [archivedChannels, isFiltering, matchesConversation],
  );

  const starredChannels = useMemo(
    () =>
      starredChannelIds
        .map((id) => channelsById.get(id))
        .filter(
          (ch): ch is ChannelSummary =>
            ch !== undefined &&
            ch.archivedAt === null &&
            matchesConversation(ch),
        ),
    [channelsById, matchesConversation, starredChannelIds],
  );

  const starredExpanded = isFiltering || !starredCollapsed;
  const channelsExpanded = isFiltering || !channelsCollapsed;
  const dmsExpanded = isFiltering || !dmsCollapsed;

  const openRoute = useCallback(
    (nextSubPath: string) => {
      navigate.toPluginPanel("chat", { subPath: nextSubPath });
      onNavigate();
    },
    [navigate, onNavigate],
  );

  const handleToggleMute = (channel: ChannelSummary) => {
    const nextMuted = !channel.muted;
    setSidebarError(null);

    const tx = beginBootstrapOptimistic(rpc, (current) =>
      recomputeBootstrapUnreadTotals({
        ...current,
        channels: current.channels.map((ch) =>
          ch.id === channel.id ? { ...ch, muted: nextMuted } : ch,
        ),
      }),
    );

    void rpc
      .call("channels.update", {
        channelId: channel.id,
        muted: nextMuted,
      })
      .then(
        (res) => {
          const updated = res?.channel as ChannelSummary | undefined;

          if (updated) {
            tx.rollback();
            store.patchBootstrap((current) =>
              recomputeBootstrapUnreadTotals({
                ...current,
                channels: current.channels.map((ch) =>
                  ch.id === channel.id
                    ? { ...ch, ...updated, muted: nextMuted }
                    : ch,
                ),
              }),
            );
          } else {
            tx.commit();
          }
        },
        (err: unknown) => {
          tx.rollback();
          setSidebarError(
            err instanceof Error ? err.message : "Failed to update channel",
          );
        },
      );
  };

  const handleLeaveChannel = (channel: ChannelSummary) => {
    setSidebarError(null);

    const tx = beginBootstrapOptimistic(rpc, (current) =>
      recomputeBootstrapUnreadTotals({
        ...current,
        channels:
          channel.kind === "private"
            ? current.channels.filter((ch) => ch.id !== channel.id)
            : current.channels.map((ch) =>
                ch.id === channel.id
                  ? {
                      ...ch,
                      isMember: false,
                      memberUserIds: ch.memberUserIds.filter(
                        (uid) => uid !== current.currentUserId,
                      ),
                    }
                  : ch,
              ),
      }),
    );

    if (activeChannelId === channel.id) {
      openRoute(buildChannelSubPath(GENERAL_CHANNEL_ID));
    }

    void rpc
      .call("channels.leave", {
        channelId: channel.id,
      })
      .then(
        () => tx.commit(),
        (err: unknown) => {
          tx.rollback();
          setSidebarError(
            err instanceof Error ? err.message : "Failed to leave channel",
          );
        },
      );
  };

  const buildChannelContextMenuItems = (
    channel: ChannelSummary,
  ): ResourceOverflowMenuItem[] => {
    const subPath = buildChannelSubPath(channel.id);
    const starred = starredChannelIds.includes(channel.id);

    return [
      {
        label:
          channel.archivedAt === null && !channel.isMember
            ? "Join & open"
            : "Open",
        icon: "ArrowUpRight",
        onSelect: () => {
          if (channel.archivedAt === null) {
            handleSelectChannel(channel.id, channel.isMember);
          } else {
            openRoute(subPath);
          }
        },
      },
      {
        label: "Copy link",
        icon: "Link2",
        onSelect: () => {
          const origin =
            typeof window !== "undefined" ? window.location.origin : "";

          void experimental_copyToClipboard({
            text: `${origin}/plugins/team-chat/chat/${subPath}`,
          });
        },
      },
      ...(channel.archivedAt === null && channel.isMember
        ? [
            { kind: "separator" as const },
            {
              label: starred ? "Unstar" : "Star",
              icon: "Star" as const,
              onSelect: () => toggleStarredChannel(channel.id),
            },
            {
              label: channel.muted ? "Unmute" : "Mute",
              icon: (channel.muted ? "Bell" : "Unavailable") as
                | "Bell"
                | "Unavailable",
              onSelect: () => handleToggleMute(channel),
            },
          ]
        : []),
      ...(channel.archivedAt === null &&
      channel.isMember &&
      channel.kind !== "dm" &&
      channel.id !== GENERAL_CHANNEL_ID
        ? [
            { kind: "separator" as const },
            {
              label: "Leave channel",
              icon: "LogOut" as const,
              tone: "destructive" as const,
              onSelect: () => handleLeaveChannel(channel),
            },
          ]
        : []),
    ];
  };

  const handleSelectChannel = (channelId: string, isMember: boolean) => {
    setSidebarError(null);
    openRoute(buildChannelSubPath(channelId));

    if (!isMember) {
      void store.ensureJoined(rpc, channelId).catch((err: unknown) => {
        setSidebarError(
          err instanceof Error ? err.message : "Failed to join channel",
        );
      });
    }
  };

  const filteredPrivateMembers = useMemo(() => {
    const q = memberFilter.trim().toLowerCase();

    if (!q) return teammates;

    return teammates.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        m.handle.toLowerCase().includes(q),
    );
  }, [memberFilter, teammates]);

  const filteredDmMembers = useMemo(() => {
    const q = dmFilter.trim().toLowerCase();

    if (!q) return teammates;

    return teammates.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        m.handle.toLowerCase().includes(q),
    );
  }, [dmFilter, teammates]);

  const channelSlugPreview = useMemo(
    () =>
      newName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/gu, "-")
        .replace(/^-+|-+$/gu, ""),
    [newName],
  );

  const handleCreateChannel = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = newName.trim();

    if (!trimmedName) return;
    const kind = newKind;
    const topic = newTopic.trim() || null;
    const members = [...selectedPrivateMembers];
    const resolvedUserId = bootstrap?.currentUserId ?? "local-owner";
    const tempId = `optimistic_ch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    const slug = trimmedName.toLowerCase().replace(/[^a-z0-9-]+/gu, "-");

    const optimisticChannel: ChannelSummary = {
      id: tempId,
      kind,
      slug,
      name: trimmedName,
      projectId: newProjectId,
      topic,
      createdBy: resolvedUserId,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      isMember: true,
      muted: false,
      lastReadSeq: 0,
      latestSeq: 0,
      unreadCount: 0,
      mentionUnreadCount: 0,
      dmPeerUserId: null,
      memberUserIds:
        kind === "private"
          ? [...new Set([resolvedUserId, ...members])]
          : [resolvedUserId],
    };

    setSidebarError(null);
    setCreateOpen(false);
    setNewName("");
    setNewTopic("");
    setNewKind("public");
    setMemberFilter("");
    setSelectedPrivateMembers([]);

    const tx = beginBootstrapOptimistic(rpc, (current) => ({
      ...current,
      channels: [...current.channels, optimisticChannel],
    }));

    store.seedOptimisticChannel(optimisticChannel);
    openRoute(buildChannelSubPath(tempId));

    const pendingCreate = rpc
      .call("channels.create", {
        kind,
        name: trimmedName,
        projectId: newProjectId,
        ...(topic ? { topic } : {}),
        ...(kind === "private" && members.length > 0
          ? { memberUserIds: members }
          : {}),
      })
      .then(
        (res) => {
          const channel = res?.channel as ChannelSummary | undefined;
          tx.rollback();

          if (channel) {
            const wasViewing = store.getActiveViewedChannelId() === tempId;
            store.migrateOptimisticChannel(tempId, channel);

            if (wasViewing) {
              openRoute(buildChannelSubPath(channel.id));
            }

            return channel.id;
          }

          store.rollbackOptimisticChannel(tempId);
          bootstrapState.invalidate();

          return GENERAL_CHANNEL_ID;
        },
        (err: unknown) => {
          tx.rollback();
          store.rollbackOptimisticChannel(tempId);

          if (store.getActiveViewedChannelId() === tempId) {
            openRoute(buildChannelSubPath(GENERAL_CHANNEL_ID));
          }

          setSidebarError(
            err instanceof Error ? err.message : "Failed to create channel",
          );
          throw err;
        },
      );

    store.registerPendingChannel(tempId, pendingCreate);
    void pendingCreate.catch(() => undefined);
  };

  const handleOpenDm = (peerUserId: string) => {
    setSidebarError(null);
    setDmOpen(false);
    setDmFilter("");

    const existing = dmChannels.find(
      (ch) => !ch.isGroupDm && ch.dmPeerUserId === peerUserId,
    );

    if (existing) {
      openRoute(buildChannelSubPath(existing.id));

      return;
    }

    const peer = profilesById.get(peerUserId);
    const resolvedUserId = currentUserId ?? "local-owner";
    const tempId = `optimistic_dm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();

    const optimisticDm: ChannelSummary = {
      id: tempId,
      kind: "dm",
      slug: null,
      name: null,
      topic: null,
      createdBy: resolvedUserId,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      isMember: true,
      muted: false,
      lastReadSeq: 0,
      latestSeq: 0,
      unreadCount: 0,
      mentionUnreadCount: 0,
      dmPeerUserId: peerUserId,
      memberUserIds: [resolvedUserId, peerUserId],
    };

    const tx = beginBootstrapOptimistic(rpc, (current) => ({
      ...current,
      channels: [...current.channels, optimisticDm],
    }));

    store.seedOptimisticChannel(optimisticDm);
    openRoute(buildChannelSubPath(tempId));

    const pendingDm = rpc
      .call("channels.openDm", {
        peerUserId,
        ...(peer ? { peerProfile: peer } : {}),
      })
      .then(
        (res) => {
          const channel = res?.channel as ChannelSummary | undefined;
          tx.rollback();

          if (channel) {
            const wasViewing = store.getActiveViewedChannelId() === tempId;
            store.migrateOptimisticChannel(tempId, channel);

            if (wasViewing) {
              openRoute(buildChannelSubPath(channel.id));
            }

            return channel.id;
          }

          store.rollbackOptimisticChannel(tempId);
          bootstrapState.invalidate();

          return GENERAL_CHANNEL_ID;
        },
        (err: unknown) => {
          tx.rollback();
          store.rollbackOptimisticChannel(tempId);

          if (store.getActiveViewedChannelId() === tempId) {
            openRoute(buildChannelSubPath(GENERAL_CHANNEL_ID));
          }

          setSidebarError(
            err instanceof Error
              ? err.message
              : "Failed to open direct message",
          );
          throw err;
        },
      );

    store.registerPendingChannel(tempId, pendingDm);
    void pendingDm.catch(() => undefined);
  };

  const handleOpenGroupDm = () => {
    if (selectedGroupDmMembers.length < 2) {
      if (selectedGroupDmMembers.length === 1 && selectedGroupDmMembers[0]) {
        handleOpenDm(selectedGroupDmMembers[0]);
      }

      return;
    }

    const memberIds = [...selectedGroupDmMembers];
    const resolvedUserId = currentUserId ?? "local-owner";

    const targetSignature = sortedMemberSignature([
      resolvedUserId,
      ...memberIds,
    ]);

    const existing = dmChannels.find(
      (ch) =>
        ch.isGroupDm === true &&
        sortedMemberSignature(ch.memberUserIds) === targetSignature,
    );

    setSidebarError(null);
    setDmOpen(false);
    setDmFilter("");
    setSelectedGroupDmMembers([]);

    if (existing) {
      openRoute(buildChannelSubPath(existing.id));

      return;
    }

    const tempId = `optimistic_gdm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();

    const optimisticGroupDm: ChannelSummary = {
      id: tempId,
      kind: "dm",
      slug: null,
      name: null,
      topic: null,
      createdBy: resolvedUserId,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      isMember: true,
      muted: false,
      lastReadSeq: 0,
      latestSeq: 0,
      unreadCount: 0,
      mentionUnreadCount: 0,
      dmPeerUserId: null,
      isGroupDm: true,
      memberUserIds: [...new Set([resolvedUserId, ...memberIds])],
    };

    const tx = beginBootstrapOptimistic(rpc, (current) => ({
      ...current,
      channels: [...current.channels, optimisticGroupDm],
    }));

    store.seedOptimisticChannel(optimisticGroupDm);
    openRoute(buildChannelSubPath(tempId));

    const pendingGroupDm = rpc
      .call("channels.openGroupDm", {
        memberUserIds: memberIds,
      })
      .then(
        (res) => {
          const channel = res?.channel as ChannelSummary | undefined;
          tx.rollback();

          if (channel) {
            const wasViewing = store.getActiveViewedChannelId() === tempId;
            store.migrateOptimisticChannel(tempId, channel);

            if (wasViewing) {
              openRoute(buildChannelSubPath(channel.id));
            }

            return channel.id;
          }

          store.rollbackOptimisticChannel(tempId);
          bootstrapState.invalidate();

          return GENERAL_CHANNEL_ID;
        },
        (err: unknown) => {
          tx.rollback();
          store.rollbackOptimisticChannel(tempId);

          if (store.getActiveViewedChannelId() === tempId) {
            openRoute(buildChannelSubPath(GENERAL_CHANNEL_ID));
          }

          setSidebarError(
            err instanceof Error ? err.message : "Failed to open group DM",
          );
          throw err;
        },
      );

    store.registerPendingChannel(tempId, pendingGroupDm);
    void pendingGroupDm.catch(() => undefined);
  };

  const activeChannelId = route.kind === "channel" ? route.channelId : null;

  const renderDmEmblem = (channel: ChannelSummary) => {
    const isGroup =
      channel.isGroupDm === true || channel.memberUserIds.length > 2;

    if (isGroup) {
      return (
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-surface-recessed text-muted-foreground">
          <Icon name="Users" className="size-3.5" />
        </span>
      );
    }

    const isSelfDm =
      channel.memberUserIds.length === 1 ||
      (currentUserId !== undefined && channel.dmPeerUserId === currentUserId);

    const peerId = isSelfDm
      ? (channel.dmPeerUserId ?? channel.memberUserIds[0] ?? currentUserId)
      : channel.dmPeerUserId;

    const peerProfile = peerId ? profilesById.get(peerId) : undefined;

    const isOnline =
      channel.dmPeerUserId !== null && onlineSet.has(channel.dmPeerUserId);

    return (
      <>
        <span
          aria-label={isOnline ? "Online" : "Offline"}
          className={`size-2 shrink-0 rounded-full ${
            isOnline ? "bg-success" : "border border-muted-foreground/50"
          }`}
        />
        <ProfileAvatar profile={peerProfile} size="sm" />
      </>
    );
  };

  return (
    <div
      data-testid="team-chat-sidebar"
      className="flex flex-col gap-3 px-2 py-1 text-sm"
    >
      {bootstrapState.error != null ? (
        <div role="alert" className="flex items-center gap-2 text-xs">
          <span>
            {bootstrapState.error instanceof Error
              ? bootstrapState.error.message
              : "Could not load conversations"}
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={bootstrapState.invalidate}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {!bootstrap && bootstrapState.error == null ? (
        <div
          role="status"
          aria-label="Loading conversations"
          className="space-y-2"
        >
          <div className="h-7 animate-pulse rounded-lg bg-surface-recessed" />
          <div className="h-7 animate-pulse rounded-lg bg-surface-recessed" />
          <div className="h-7 animate-pulse rounded-lg bg-surface-recessed" />
        </div>
      ) : null}
      {sidebarError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-surface-destructive-border bg-surface-destructive px-2.5 py-1.5 text-xs text-destructive-text"
        >
          <span className="min-w-0 flex-1 truncate">{sidebarError}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setSidebarError(null)}
            className="shrink-0 rounded-md p-0.5 hover:bg-state-hover"
          >
            <Icon name="X" className="size-3" />
          </button>
        </div>
      ) : null}

      <div className="relative">
        <Icon
          name="Search"
          aria-hidden="true"
          className="pointer-events-none absolute left-2 pointer-coarse:left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-subtle-foreground"
        />
        <Input
          value={filterQuery}
          onChange={(e) => setFilterQuery(e.target.value)}
          placeholder="Find a conversation…"
          aria-label="Find a conversation"
          className={`h-7 rounded-lg border-transparent bg-surface-recessed pl-7 pr-7 pointer-coarse:pl-8 pointer-coarse:pr-8 text-xs placeholder:text-subtle-foreground focus-visible:border-ring/60 ${WELL_INSET_CLASS}`}
        />
        {filterQuery.length > 0 ? (
          <button
            type="button"
            aria-label="Clear filter"
            onClick={() => setFilterQuery("")}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="X" className="size-3" />
          </button>
        ) : null}
      </div>

      <ChannelPaneButton
        subPath="threads"
        paneTitle="Threads"
        contextMenuItems={[
          {
            label: "Open",
            icon: "ArrowUpRight",
            onSelect: () => openRoute("threads"),
          },
        ]}
        type="button"
        onPointerDown={() => store.prefetchMyThreads(rpc)}
        onMouseEnter={() => store.prefetchMyThreads(rpc)}
        onFocus={() => store.prefetchMyThreads(rpc)}
        onClick={() => openRoute("threads")}
        className={`flex items-center justify-between rounded-[10px] px-2 py-1.5 text-left text-sm ${
          route.kind === "threads"
            ? "bg-state-active font-medium text-foreground"
            : "text-muted-foreground hover:bg-state-hover hover:text-foreground"
        }`}
      >
        <span className="flex items-center gap-2">
          <Icon name="MessageSquare" className="size-4 shrink-0" />
          <span>Threads</span>
        </span>
        {(bootstrap?.totalThreadUnreadCount ?? 0) > 0 ? (
          <span className="rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold leading-none text-destructive-foreground">
            {bootstrap!.totalThreadUnreadCount}
          </span>
        ) : null}
      </ChannelPaneButton>

      {bootstrap?.currentUserRole === "owner" &&
      bootstrap.slackImportStatus === "running" ? (
        <button
          type="button"
          onPointerDown={() => store.prefetchSlackImportState(rpc)}
          onMouseEnter={() => store.prefetchSlackImportState(rpc)}
          onFocus={() => store.prefetchSlackImportState(rpc)}
          onClick={() => openRoute("import")}
          className={`flex items-center justify-between rounded-[10px] px-2 py-1.5 text-left text-sm ${
            route.kind === "import"
              ? "bg-state-active font-medium text-foreground"
              : "text-muted-foreground hover:bg-state-hover hover:text-foreground"
          }`}
        >
          <span className="flex items-center gap-2">
            <Icon name="ExternalLink" className="size-4 shrink-0" />
            <span>Import from Slack</span>
          </span>
          <span className="rounded-full bg-surface-selected px-1.5 py-0.5 text-2xs font-semibold leading-none text-foreground">
            Running
          </span>
        </button>
      ) : null}

      {starredChannels.length > 0 ? (
        <section aria-label="Starred">
          <ResourceContextMenu
            label="Starred"
            items={[
              {
                label: starredExpanded ? "Collapse" : "Expand",
                icon: starredExpanded ? "ChevronRight" : "ChevronDown",
                onSelect: () => setStarredCollapsed((collapsed) => !collapsed),
              },
            ]}
          >
            <div className="mb-1 flex items-center justify-between px-1.5">
              <button
                type="button"
                aria-expanded={starredExpanded}
                onClick={() => setStarredCollapsed((collapsed) => !collapsed)}
                className="flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-caption font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
              >
                <Icon
                  name="ChevronRight"
                  aria-hidden="true"
                  className={`size-3 shrink-0 ${DISCLOSURE_CHEVRON_TRANSITION} ${starredExpanded ? "rotate-90" : ""}`}
                />
                <span>Starred</span>
              </button>
            </div>
          </ResourceContextMenu>
          {starredExpanded ? (
            <div className="space-y-0.5">
              {starredChannels.map((channel) => {
                const active = activeChannelId === channel.id;
                const hasUnread = channel.unreadCount > 0 && !channel.muted;

                const label = channelDisplayName(
                  channel,
                  profilesById,
                  currentUserId,
                );

                return (
                  <ChannelPaneButton
                    key={channel.id}
                    channelId={channel.id}
                    paneTitle={label}
                    contextMenuItems={buildChannelContextMenuItems(channel)}
                    type="button"
                    onPointerDown={() => store.prefetchChannel(rpc, channel.id)}
                    onMouseEnter={() => store.prefetchChannel(rpc, channel.id)}
                    onFocus={() => store.prefetchChannel(rpc, channel.id)}
                    onClick={() => {
                      handleSelectChannel(channel.id, channel.isMember);
                    }}
                    className={`flex w-full items-center justify-between rounded-[10px] px-2 py-1 text-left ${conversationRowClass(active, hasUnread, channel.muted)}`}
                  >
                    {channel.kind === "dm" ? (
                      <span className="flex min-w-0 items-center gap-2">
                        {renderDmEmblem(channel)}
                        <span className="truncate">{label}</span>
                      </span>
                    ) : (
                      <span className="flex min-w-0 items-center gap-1.5">
                        {channel.kind === "private" ? (
                          <Icon name="Lock" className="size-3.5 shrink-0" />
                        ) : (
                          <span className="flex size-4 shrink-0 items-center justify-center font-mono text-xs">
                            #
                          </span>
                        )}
                        <span className="truncate">{label}</span>
                      </span>
                    )}
                    {channel.kind === "dm" ? (
                      hasUnread ? (
                        <span className="ml-1 shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold leading-none text-destructive-foreground">
                          {channel.unreadCount}
                        </span>
                      ) : null
                    ) : channel.mentionUnreadCount > 0 && !channel.muted ? (
                      <span className="ml-1 shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold leading-none text-destructive-foreground">
                        {channel.mentionUnreadCount}
                      </span>
                    ) : hasUnread ? (
                      <span className="ml-1 size-1.5 shrink-0 rounded-full bg-foreground" />
                    ) : null}
                  </ChannelPaneButton>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      <section aria-label="Channels">
        <ResourceContextMenu
          label="Channels"
          items={[
            {
              label: channelsExpanded ? "Collapse" : "Expand",
              icon: channelsExpanded ? "ChevronRight" : "ChevronDown",
              onSelect: () => setChannelsCollapsed((collapsed) => !collapsed),
            },
            {
              label: "Create channel",
              icon: "Plus",
              onSelect: () => {
                setNewProjectId(projectId);
                setCreateOpen(true);
              },
            },
          ]}
        >
          <div className="mb-1 flex items-center justify-between px-1.5">
            <button
              type="button"
              aria-expanded={channelsExpanded}
              onClick={() => setChannelsCollapsed((collapsed) => !collapsed)}
              className="flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-caption font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
            >
              <Icon
                name="ChevronRight"
                aria-hidden="true"
                className={`size-3 shrink-0 ${DISCLOSURE_CHEVRON_TRANSITION} ${channelsExpanded ? "rotate-90" : ""}`}
              />
              <span>Channels</span>
            </button>
            <button
              type="button"
              aria-label="Create channel"
              onClick={() => {
                setNewProjectId(projectId);
                setCreateOpen(true);
              }}
              className="rounded-md p-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              <Icon name="Plus" className="size-3.5" />
            </button>
          </div>
        </ResourceContextMenu>
        {channelsExpanded ? (
          <div className="space-y-0.5">
            {channelRows.map((channel) => {
              if (channel === "other") {
                const expanded = isFiltering || otherChannelsOpen;

                return (
                  <button
                    key="other-channels"
                    type="button"
                    className="flex w-full items-center gap-1.5 rounded-[10px] px-2 py-1 text-left text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
                    aria-expanded={expanded}
                    onClick={() => setOtherChannelsOpen((open) => !open)}
                  >
                    <Icon
                      name="ChevronRight"
                      aria-hidden="true"
                      className={`size-3.5 ${DISCLOSURE_CHEVRON_TRANSITION} ${expanded ? "rotate-90" : ""}`}
                    />
                    <span>Other channels</span>
                  </button>
                );
              }

              const active = activeChannelId === channel.id;
              const hasUnread = channel.unreadCount > 0 && !channel.muted;

              return (
                <div key={channel.id} className="group flex items-center gap-1">
                  <ChannelPaneButton
                    channelId={channel.id}
                    paneTitle={channelDisplayName(
                      channel,
                      profilesById,
                      currentUserId,
                    )}
                    contextMenuItems={buildChannelContextMenuItems(channel)}
                    type="button"
                    onPointerDown={() => store.prefetchChannel(rpc, channel.id)}
                    onMouseEnter={() => store.prefetchChannel(rpc, channel.id)}
                    onFocus={() => store.prefetchChannel(rpc, channel.id)}
                    onClick={() => {
                      handleSelectChannel(channel.id, channel.isMember);
                    }}
                    className={`flex min-w-0 flex-1 items-center justify-between rounded-[10px] px-2 py-1 text-left ${conversationRowClass(active, hasUnread, channel.muted)}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {channel.kind === "private" ? (
                        <Icon name="Lock" className="size-3.5 shrink-0" />
                      ) : (
                        <span className="flex size-4 shrink-0 items-center justify-center font-mono text-xs">
                          #
                        </span>
                      )}
                      <span className="truncate">
                        {channelDisplayName(
                          channel,
                          profilesById,
                          currentUserId,
                        )}
                      </span>
                      {!channel.isMember ? (
                        <span className="rounded-md bg-surface-recessed px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                          Join
                        </span>
                      ) : null}
                    </span>
                    {channel.mentionUnreadCount > 0 && !channel.muted ? (
                      <span className="ml-1 shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold leading-none text-destructive-foreground">
                        {channel.mentionUnreadCount}
                      </span>
                    ) : hasUnread ? (
                      <span className="ml-1 size-1.5 shrink-0 rounded-full bg-foreground" />
                    ) : null}
                  </ChannelPaneButton>
                  {channel.isMember ? (
                    <button
                      type="button"
                      aria-label={
                        channel.muted
                          ? `Unmute ${channel.name}`
                          : `Mute ${channel.name}`
                      }
                      title={channel.muted ? "Unmute channel" : "Mute channel"}
                      onClick={() => handleToggleMute(channel)}
                      className={`rounded-md p-1 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground ${
                        channel.muted
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 pointer-coarse:opacity-100"
                      }`}
                    >
                      <Icon
                        name={channel.muted ? "Unavailable" : "Bell"}
                        className="size-3"
                      />
                    </button>
                  ) : null}
                  {channel.isMember && channel.id !== GENERAL_CHANNEL_ID ? (
                    <button
                      type="button"
                      aria-label={`Leave ${channel.name}`}
                      title="Leave channel"
                      onClick={() => handleLeaveChannel(channel)}
                      className="rounded-md p-1 text-xs text-muted-foreground opacity-0 hover:bg-state-hover hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 pointer-coarse:opacity-100"
                    >
                      <Icon name="X" className="size-3" />
                    </button>
                  ) : null}
                </div>
              );
            })}
            {visibleArchivedChannels.length > 0 ? (
              <details open={isFiltering ? true : undefined} className="pt-1.5">
                <summary className="group/archived flex cursor-pointer list-none items-center gap-1 select-none px-2 py-1 text-caption font-medium text-muted-foreground hover:text-foreground">
                  <Icon
                    name="ChevronRight"
                    aria-hidden="true"
                    className={`size-3 shrink-0 ${DISCLOSURE_CHEVRON_TRANSITION} group-open/archived:rotate-90`}
                  />
                  <span>Archived ({visibleArchivedChannels.length})</span>
                </summary>
                <div className="mt-0.5 space-y-0.5">
                  {visibleArchivedChannels.map((channel) => {
                    const active = activeChannelId === channel.id;

                    return (
                      <ChannelPaneButton
                        channelId={channel.id}
                        paneTitle={channelDisplayName(
                          channel,
                          profilesById,
                          currentUserId,
                        )}
                        contextMenuItems={buildChannelContextMenuItems(channel)}
                        key={channel.id}
                        type="button"
                        onPointerDown={() =>
                          store.prefetchChannel(rpc, channel.id)
                        }
                        onMouseEnter={() =>
                          store.prefetchChannel(rpc, channel.id)
                        }
                        onFocus={() => store.prefetchChannel(rpc, channel.id)}
                        onClick={() =>
                          openRoute(buildChannelSubPath(channel.id))
                        }
                        className={`flex w-full items-center gap-1.5 rounded-[10px] px-2 py-1 text-left text-xs ${conversationRowClass(active, false, false)}`}
                      >
                        <Icon
                          name="Archive"
                          className="size-3.5 shrink-0 text-subtle-foreground"
                        />
                        <span className="truncate">
                          {channelDisplayName(
                            channel,
                            profilesById,
                            currentUserId,
                          )}
                        </span>
                      </ChannelPaneButton>
                    );
                  })}
                </div>
              </details>
            ) : null}
          </div>
        ) : null}
      </section>

      <section aria-label="Direct messages">
        <ResourceContextMenu
          label="Direct messages"
          items={[
            {
              label: dmsExpanded ? "Collapse" : "Expand",
              icon: dmsExpanded ? "ChevronRight" : "ChevronDown",
              onSelect: () => setDmsCollapsed((collapsed) => !collapsed),
            },
            {
              label: "New direct message",
              icon: "Plus",
              onSelect: () => setDmOpen(true),
            },
          ]}
        >
          <div className="mb-1 flex items-center justify-between px-1.5">
            <button
              type="button"
              aria-expanded={dmsExpanded}
              onClick={() => setDmsCollapsed((collapsed) => !collapsed)}
              className="flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-caption font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
            >
              <Icon
                name="ChevronRight"
                aria-hidden="true"
                className={`size-3 shrink-0 ${DISCLOSURE_CHEVRON_TRANSITION} ${dmsExpanded ? "rotate-90" : ""}`}
              />
              <span>Direct messages</span>
            </button>
            <button
              type="button"
              aria-label="New direct message"
              onClick={() => setDmOpen(true)}
              className="rounded-md p-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              <Icon name="Plus" className="size-3.5" />
            </button>
          </div>
        </ResourceContextMenu>
        {dmsExpanded ? (
          <div className="space-y-0.5">
            {visibleDmChannels.length === 0 ? (
              !isFiltering ? (
                <button
                  type="button"
                  onClick={() => setDmOpen(true)}
                  className="w-full rounded-[10px] px-2 py-1 text-left text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  + Start a 1:1 conversation
                </button>
              ) : null
            ) : (
              visibleDmChannels.map((channel) => {
                const active = activeChannelId === channel.id;
                const hasUnread = channel.unreadCount > 0 && !channel.muted;

                return (
                  <ChannelPaneButton
                    channelId={channel.id}
                    paneTitle={channelDisplayName(
                      channel,
                      profilesById,
                      currentUserId,
                    )}
                    contextMenuItems={buildChannelContextMenuItems(channel)}
                    key={channel.id}
                    type="button"
                    onPointerDown={() => store.prefetchChannel(rpc, channel.id)}
                    onMouseEnter={() => store.prefetchChannel(rpc, channel.id)}
                    onFocus={() => store.prefetchChannel(rpc, channel.id)}
                    onClick={() => openRoute(buildChannelSubPath(channel.id))}
                    className={`flex w-full items-center justify-between rounded-[10px] px-2 py-1 text-left ${conversationRowClass(active, hasUnread, channel.muted)}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {renderDmEmblem(channel)}
                      <span className="truncate">
                        {channelDisplayName(
                          channel,
                          profilesById,
                          currentUserId,
                        )}
                      </span>
                    </span>
                    {hasUnread ? (
                      <span className="ml-1 shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold leading-none text-destructive-foreground">
                        {channel.unreadCount}
                      </span>
                    ) : null}
                  </ChannelPaneButton>
                );
              })
            )}
          </div>
        ) : null}
      </section>

      {isFiltering &&
      starredChannels.length === 0 &&
      channelRows.length === 0 &&
      visibleArchivedChannels.length === 0 &&
      visibleDmChannels.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-subtle-foreground">
          No matching conversations
        </p>
      ) : null}

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);

          if (!open) {
            setMemberFilter("");
          }
        }}
      >
        <DialogContent className="duration-(--motion-duration-fast)">
          <DialogHeader>
            <DialogTitle>Create channel</DialogTitle>
          </DialogHeader>
          <form
            id="team-chat-create-channel"
            onSubmit={handleCreateChannel}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={newKind === "public" ? "default" : "outline"}
                  onClick={() => setNewKind("public")}
                >
                  # Public
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={newKind === "private" ? "default" : "outline"}
                  onClick={() => setNewKind("private")}
                >
                  Private
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {newKind === "public"
                  ? "Anyone in the workspace can view and join this channel."
                  : "Invite-only. Only selected members can view messages."}
              </p>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                Name
              </span>
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="design-crit"
                aria-label="Channel name"
              />
              {channelSlugPreview ? (
                <span className="block text-caption text-muted-foreground">
                  Channel handle: #{channelSlugPreview}
                </span>
              ) : null}
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                Topic (optional)
              </span>
              <Input
                value={newTopic}
                onChange={(e) => setNewTopic(e.target.value)}
                placeholder="Weekly design reviews"
              />
            </label>
            <ChannelProjectField
              value={newProjectId}
              onChange={setNewProjectId}
            />
            {newKind === "private" && teammates.length > 0 ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">
                  Members
                </span>
                {teammates.length > 6 ? (
                  <Input
                    value={memberFilter}
                    onChange={(e) => setMemberFilter(e.target.value)}
                    placeholder="Filter teammates..."
                    className="h-8 text-xs"
                  />
                ) : null}
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                  {filteredPrivateMembers.map((member) => {
                    const checked = selectedPrivateMembers.includes(
                      member.userId,
                    );

                    return (
                      <label
                        key={member.userId}
                        className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-state-hover"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => {
                            setSelectedPrivateMembers((prev) =>
                              event.target.checked
                                ? [...prev, member.userId]
                                : prev.filter((id) => id !== member.userId),
                            );
                          }}
                        />
                        <span className="font-medium text-foreground">
                          {member.displayName}
                        </span>
                        <span className="text-muted-foreground">
                          @{member.handle}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </form>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="team-chat-create-channel"
              disabled={newName.trim().length === 0}
            >
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dmOpen}
        onOpenChange={(open) => {
          setDmOpen(open);

          if (!open) {
            setSelectedGroupDmMembers([]);
            setDmFilter("");
          }
        }}
      >
        <DialogContent className="duration-(--motion-duration-fast)">
          <DialogHeader>
            <DialogTitle>Start a direct message</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Click a teammate to start a 1:1 chat, or check multiple people for a
            group DM.
          </p>
          {teammates.length > 0 ? (
            <Input
              value={dmFilter}
              onChange={(e) => setDmFilter(e.target.value)}
              placeholder="Filter teammates..."
              aria-label="Filter teammates"
              className="h-8 text-xs"
            />
          ) : null}
          <div className="max-h-64 space-y-1.5 overflow-y-auto">
            {teammates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No teammates joined yet. Invite teammates in Settings → Team.
              </p>
            ) : filteredDmMembers.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted-foreground">
                No matching teammates found.
              </p>
            ) : (
              filteredDmMembers.map((member) => {
                const checked = selectedGroupDmMembers.includes(member.userId);

                return (
                  <div
                    key={member.userId}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-state-hover"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        handleOpenDm(member.userId);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span
                        className={`size-2 shrink-0 rounded-full ${
                          onlineSet.has(member.userId)
                            ? "bg-success"
                            : "border border-muted-foreground/50"
                        }`}
                      />
                      <span className="truncate font-medium">
                        {member.displayName}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        @{member.handle}
                      </span>
                    </button>
                    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={`Include ${member.displayName} in group DM`}
                        onChange={(e) => {
                          setSelectedGroupDmMembers((prev) =>
                            e.target.checked
                              ? [...prev, member.userId]
                              : prev.filter((id) => id !== member.userId),
                          );
                        }}
                      />
                      <span>Group</span>
                    </label>
                  </div>
                );
              })
            )}
          </div>
          {selectedGroupDmMembers.length >= 1 ? (
            <DialogFooter>
              <Button type="button" onClick={handleOpenGroupDm}>
                {selectedGroupDmMembers.length === 1
                  ? "Start DM"
                  : `Start group DM (${selectedGroupDmMembers.length + 1})`}
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>

      {bootstrap?.currentUserRole === "owner" &&
      bootstrap.slackImportStatus !== "running" ? (
        <div className="border-t border-border-hairline pt-2">
          <button
            type="button"
            onPointerDown={() => store.prefetchSlackImportState(rpc)}
            onMouseEnter={() => store.prefetchSlackImportState(rpc)}
            onFocus={() => store.prefetchSlackImportState(rpc)}
            onClick={() => openRoute("import")}
            className={`flex w-full items-center justify-between rounded-[10px] px-2 py-1.5 text-left text-xs ${
              route.kind === "import"
                ? "bg-state-active font-medium text-foreground"
                : "text-muted-foreground hover:bg-state-hover hover:text-foreground"
            }`}
          >
            <span className="flex items-center gap-2">
              <Icon name="ExternalLink" className="size-3.5 shrink-0" />
              <span>Import from Slack</span>
            </span>
          </button>
        </div>
      ) : null}

      {teamMe &&
      teamMe.role !== "owner" &&
      !teamMe.hasExecutionHost &&
      !dismissedMachineCard ? (
        <div
          data-testid="team-chat-add-computer-card"
          className="rounded-xl border border-border bg-card p-3 text-xs shadow-card"
        >
          <div className="flex items-start justify-between gap-2">
            <p className="font-medium text-foreground">
              Add your computer to run agents
            </p>
            <button
              type="button"
              aria-label="Dismiss computer prompt"
              onClick={() => {
                setDismissedMachineCard(true);

                try {
                  window.localStorage.setItem(
                    "team-chat:dismiss-add-machine",
                    "1",
                  );
                } catch {}
              }}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <Icon name="X" className="size-3.5" />
            </button>
          </div>
          <p className="mt-1 text-muted-foreground">
            Connect your Mac or Linux computer so your agent tasks run on your
            own machine.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-2 w-full"
            onClick={() => {
              navigate.experimental_navigateToPath?.("/settings/machines");
              onNavigate();
            }}
          >
            Add your computer
          </Button>
        </div>
      ) : null}
    </div>
  );
});

export function ChatSidebar(props: ExperimentalPluginNavPanelSidebarProps) {
  return <ChatSidebarInner {...props} />;
}
