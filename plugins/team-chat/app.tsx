import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { MessageRowsSkeleton, PinnedMessagesSkeleton } from "./app/load-state";
import { LoadError } from "@omnyo/shared-ui/load-error";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  useRpc,
  useRealtimeConnectionState,
  type ExperimentalPluginPaletteItem,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { isContainerContextMenuTarget } from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ResourceContextMenu } from "@/components/ui/resource-list";
import { useResourceRouteLabel } from "@/components/ui/resource-route-label";
import type { teamChatRpcContract } from "./contract";
import {
  GENERAL_CHANNEL_ID,
  type AttachmentSummary,
  type ChannelBookmark,
  type ChannelSummary,
} from "./contract-shared";
import { ChannelTimeline } from "./app/ChannelTimeline";
import { ChatMarkdown } from "./app/ChatMarkdown";
import {
  avatarTintStyle,
  COMPOSER_DOCK_FADE_CLASS,
  WELL_INSET_CLASS,
} from "./app/depth";
import { ChatSidebar } from "./app/ChatSidebar";
import { ChannelProjectField } from "./app/ChannelProjectField";
import { useTeamNeedsYouItems } from "./app/needs-you";
import { MessageComposer } from "./app/MessageComposer";
import { SearchModal } from "./app/SearchModal";
import { SlackImportView } from "./app/SlackImportView";
import { toggleStarredChannel, useStarredChannelIds } from "./app/starred";
import {
  TeamChatRealtimeOverlay,
  beginBootstrapOptimistic,
  getChatStore,
  recomputeBootstrapUnreadTotals,
  setLastVisitedChannelId,
  subscribeChatRealtimeEvent,
  triggerOpenTeamChat,
  useChannelMessages,
  useChannelPins,
  useOnlineUserIds,
  useTeamChatBadge,
  useTeamChatBootstrap,
} from "./app/state";
import { ThreadPane } from "./app/ThreadPane";
import { ThreadsView } from "./app/ThreadsView";
import {
  buildChannelSubPath,
  channelDisplayName,
  parseTeamChatSubPath,
} from "./app/types";

function readMsgQueryParam(): string | null {
  if (typeof window === "undefined") return null;

  return new URLSearchParams(window.location.search).get("msg");
}

function useReactiveMsgQueryParam(subPath: string | undefined): string | null {
  const [msgId, setMsgId] = useState<string | null>(() => readMsgQueryParam());

  useEffect(() => {
    setMsgId(readMsgQueryParam());

    if (typeof window === "undefined") return;
    const sync = () => setMsgId(readMsgQueryParam());
    window.addEventListener("popstate", sync);

    return () => {
      window.removeEventListener("popstate", sync);
    };
  }, [subPath]);

  return msgId;
}

function useContainerCompactThread(
  containerRef: React.RefObject<HTMLDivElement | null>,
): boolean {
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    const el = containerRef.current;

    if (!el || typeof ResizeObserver === "undefined") return;

    const update = (width: number) => {
      setCompact(width > 0 && width < 720);
    };

    update(el.getBoundingClientRect().width);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];

      if (entry) update(entry.contentRect.width);
    });

    observer.observe(el);

    return () => observer.disconnect();
  }, [containerRef]);

  return compact;
}

export function TeamChatPanel({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getChatStore(rpc);
  const navigate = experimental_useAppNavigate();
  const bootstrapState = useTeamChatBootstrap();
  const bootstrap = bootstrapState.data;
  const route = parseTeamChatSubPath(subPath);
  const routeHighlightMessageId = useReactiveMsgQueryParam(subPath);

  const activeChannelId =
    route.kind === "channel" ? route.channelId : GENERAL_CHANNEL_ID;

  const activeRootMessageId =
    route.kind === "channel" ? route.rootMessageId : null;

  const channelState = useChannelMessages(rpc, activeChannelId);
  const pinsState = useChannelPins(rpc, activeChannelId);
  const onlineUserIds = useOnlineUserIds(bootstrap?.onlineUserIds ?? []);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const compactThread = useContainerCompactThread(containerRef);
  const [searchOpen, setSearchOpen] = useState(false);
  const [channelDetailsOpen, setChannelDetailsOpen] = useState(false);

  const [detailsTab, setDetailsTab] = useState<
    "about" | "bookmarks" | "members"
  >("about");

  const [nameDraft, setNameDraft] = useState("");
  const [topicDraft, setTopicDraft] = useState("");
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [projectDraft, setProjectDraft] = useState<string | null>(null);
  const [bookmarkTitleDraft, setBookmarkTitleDraft] = useState("");
  const [bookmarkUrlDraft, setBookmarkUrlDraft] = useState("");
  const [pinsOpen, setPinsOpen] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);

  const [localHighlightMessageId, setLocalHighlightMessageId] = useState<
    string | null
  >(null);

  const highlightMessageId = routeHighlightMessageId ?? localHighlightMessageId;

  const [channelDetailsError, setChannelDetailsError] = useState<string | null>(
    null,
  );

  const profiles = useMemo(
    () => bootstrap?.profiles ?? [],
    [bootstrap?.profiles],
  );

  const channels = useMemo(
    () => bootstrap?.channels ?? [],
    [bootstrap?.channels],
  );

  const userGroups = useMemo(
    () => bootstrap?.userGroups ?? [],
    [bootstrap?.userGroups],
  );

  const {
    profilesById,
    allChannels,
    channelsById,
    mentionHandles,
    userGroupHandles,
    customEmojisByName,
  } = bootstrapState.derived;

  const activeChannel = channelsById.get(activeChannelId) ?? null;
  const starredChannelIds = useStarredChannelIds();

  const isStarred = activeChannel
    ? starredChannelIds.includes(activeChannel.id)
    : false;

  const currentUserId = bootstrap?.currentUserId ?? "local-owner";
  const hasBootstrap = bootstrap !== undefined;

  const conversationTitle =
    route.kind === "threads"
      ? "Threads"
      : route.kind === "import"
        ? "Import from Slack"
        : route.kind === "export"
          ? "Export to Slack ZIP"
          : activeChannel
            ? `${activeChannel.kind === "public" ? "#" : ""}${channelDisplayName(activeChannel, profilesById, currentUserId)}`
            : "#general";

  const ownsWindowRoute =
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/plugins/team-chat/");

  useResourceRouteLabel(
    hasBootstrap && ownsWindowRoute ? conversationTitle : null,
    subPath,
  );

  const activeChannelIdRef = useRef(activeChannelId);
  activeChannelIdRef.current = activeChannelId;
  const currentUserIdRef = useRef(currentUserId);
  currentUserIdRef.current = currentUserId;

  useEffect(() => {
    if (route.kind === "channel") {
      store.setActiveRouteView(activeChannelId, activeRootMessageId);
      setLastVisitedChannelId(activeChannelId);
    } else {
      store.setActiveRouteView(null, null);
    }
  }, [activeChannelId, activeRootMessageId, route.kind, store]);

  useEffect(() => {
    if (route.kind !== "channel" || !hasBootstrap) return;
    void store.loadChannel(rpc, activeChannelId);
    store.prefetchIdleChannels(rpc, activeChannelId);
  }, [activeChannelId, hasBootstrap, route.kind, rpc, store]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(
    () =>
      subscribeChatRealtimeEvent((event) => {
        if (event.type === "read.updated" || event.__handledByStore) {
          return;
        }

        if (
          route.kind === "channel" &&
          (event.type === "reconcile" || event.channelId === activeChannelId)
        ) {
          void store.loadChannel(rpc, activeChannelId, {
            silent: true,
            force: true,
          });
        }
      }),
    [activeChannelId, route.kind, rpc, store],
  );

  const handleLoadMore = useCallback(() => {
    void store.loadMoreChannel(rpc, activeChannelIdRef.current);
  }, [rpc, store]);

  const handleCopyLink = useCallback(
    (messageId: string, rootMessageId?: string) => {
      if (typeof window === "undefined") return;

      const sub = buildChannelSubPath(
        activeChannelIdRef.current,
        rootMessageId,
      );

      const url = `${window.location.origin}/plugins/team-chat/chat/${sub}?msg=${encodeURIComponent(messageId)}`;
      void navigator.clipboard?.writeText(url).catch(() => undefined);
    },
    [],
  );

  const handleReplyThread = useCallback(
    (rootId: string) => {
      navigate.toPluginPanel("chat", {
        subPath: buildChannelSubPath(activeChannelIdRef.current, rootId),
      });
    },
    [navigate],
  );

  const handlePrefetchThread = useCallback(
    (rootId: string) => {
      store.prefetchThread(rpc, rootId);
    },
    [rpc, store],
  );

  const jumpToMessage = useCallback(
    (channelId: string, targetMsgId: string, rootMessageId?: string | null) => {
      setLocalHighlightMessageId(targetMsgId);
      navigate.toPluginPanel("chat", {
        subPath: buildChannelSubPath(channelId, rootMessageId),
      });

      window.setTimeout(() => {
        const el = document.getElementById(`team-chat-msg-${targetMsgId}`);

        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }, 60);
    },
    [navigate],
  );

  const openChannelDetails = useCallback(
    (tab: "about" | "bookmarks" | "members" = "about") => {
      if (!activeChannel) return;
      setNameDraft(activeChannel.name ?? "");
      setTopicDraft(activeChannel.topic ?? "");
      setDescriptionDraft(activeChannel.description ?? "");
      setProjectDraft(activeChannel.projectId ?? null);
      setBookmarkTitleDraft("");
      setBookmarkUrlDraft("");
      setChannelDetailsError(null);
      setDetailsTab(tab);
      setChannelDetailsOpen(true);
    },
    [activeChannel],
  );

  const handleOpenPins = useCallback(() => {
    const channelId = activeChannelIdRef.current;

    if (!channelId) return;
    setPinsOpen(true);
    void store.loadPins(rpc, channelId, { force: !pinsState.loaded });
  }, [pinsState.loaded, rpc, store]);

  const handleTogglePin = useCallback(
    (messageId: string, nextPinned: boolean) => {
      setPanelError(null);
      store.togglePin(rpc, {
        channelId: activeChannelIdRef.current,
        messageId,
        nextPinned,
        currentUserId: currentUserIdRef.current,
        onError: setPanelError,
      });
    },
    [rpc, store],
  );

  const handleToggleReaction = useCallback(
    (messageId: string, emoji: string) => {
      setPanelError(null);
      store.toggleReaction(rpc, {
        channelId: activeChannelIdRef.current,
        messageId,
        emoji,
        currentUserId: currentUserIdRef.current,
        onError: setPanelError,
      });
    },
    [rpc, store],
  );

  const handleEditMessage = useCallback(
    async (messageId: string, body: string) => {
      setPanelError(null);
      await store.editMessage(rpc, {
        channelId: activeChannelIdRef.current,
        messageId,
        body,
      });
    },
    [rpc, store],
  );

  const handleDeleteMessage = useCallback(
    async (messageId: string) => {
      setPanelError(null);
      await store.deleteMessage(rpc, {
        channelId: activeChannelIdRef.current,
        messageId,
      });
    },
    [rpc, store],
  );

  const handleSendMessage = useCallback(
    async ({
      body,
      attachmentIds,
      attachments = [],
      resolveAttachments,
    }: {
      body: string;
      attachmentIds: string[];
      attachments?: AttachmentSummary[];
      resolveAttachments?: () => Promise<AttachmentSummary[]>;
    }) => {
      setPanelError(null);
      await store.sendChannelMessage(rpc, {
        channelId: activeChannelIdRef.current,
        body,
        attachmentIds,
        attachments,
        resolveAttachments,
        currentUserId: currentUserIdRef.current,
      });
    },
    [rpc, store],
  );

  const timelineLastReadSeq =
    channelState.initialLastReadSeq ?? activeChannel?.lastReadSeq ?? 0;

  const invitableMembers = useMemo(
    () =>
      activeChannel && !activeChannel.audienceLocked
        ? profiles.filter(
            (profile) =>
              (profile.source ?? "omnyo") === "omnyo" &&
              !profile.revokedAt &&
              !activeChannel.memberUserIds.includes(profile.userId),
          )
        : [],
    [activeChannel, profiles],
  );

  const pinnedMessages = pinsState.messages;

  return (
    <div
      ref={containerRef}
      data-testid="team-chat-panel"
      className="flex min-h-0 flex-1 overflow-hidden"
    >
      <div className="@container flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border-hairline px-4">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              {route.kind === "channel" && activeChannel ? (
                activeChannel.kind === "private" ? (
                  <Icon
                    name="Lock"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                ) : activeChannel.kind === "dm" ? (
                  activeChannel.isGroupDm ? (
                    <Icon
                      name="Users"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  ) : (
                    <span
                      aria-label={
                        activeChannel.dmPeerUserId &&
                        onlineUserIds.includes(activeChannel.dmPeerUserId)
                          ? "Online"
                          : "Offline"
                      }
                      className={`size-2.5 shrink-0 rounded-full ${
                        activeChannel.dmPeerUserId &&
                        onlineUserIds.includes(activeChannel.dmPeerUserId)
                          ? "bg-success"
                          : "border border-muted-foreground/50"
                      }`}
                    />
                  )
                ) : null
              ) : null}
              <h1 className="truncate text-sm font-semibold text-foreground">
                {conversationTitle}
              </h1>
              {route.kind === "channel" &&
              activeChannel &&
              !activeChannel.archivedAt ? (
                <button
                  type="button"
                  aria-label={
                    isStarred ? "Unstar conversation" : "Star conversation"
                  }
                  aria-pressed={isStarred}
                  onClick={() => toggleStarredChannel(activeChannel.id)}
                  className={`inline-flex size-6 shrink-0 items-center justify-center rounded-md transition-colors duration-(--motion-duration-fast) hover:bg-state-hover ${
                    isStarred
                      ? "text-attention-text"
                      : "text-subtle-foreground hover:text-foreground"
                  }`}
                >
                  <Icon name="Star" className="size-3.5" />
                </button>
              ) : null}
              {route.kind === "channel" && activeChannel?.archivedAt ? (
                <span className="shrink-0 rounded-md bg-surface-recessed px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                  Archived
                </span>
              ) : null}
            </div>
            {route.kind === "channel" &&
            activeChannel &&
            activeChannel.kind !== "dm" ? (
              (activeChannel.topic ?? activeChannel.description) ? (
                <button
                  type="button"
                  title="Edit topic & details"
                  onClick={() => openChannelDetails("about")}
                  className="hidden @md:block max-w-full truncate text-left text-xs text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:text-foreground"
                >
                  {activeChannel.topic ?? activeChannel.description}
                </button>
              ) : !activeChannel.archivedAt ? (
                <button
                  type="button"
                  onClick={() => openChannelDetails("about")}
                  className="hidden @md:block max-w-full truncate text-left text-caption text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:text-foreground"
                >
                  Add a topic
                </button>
              ) : null
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {route.kind === "channel" && activeChannel ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onPointerDown={() => store.prefetchPins(rpc, activeChannel.id)}
                onMouseEnter={() => store.prefetchPins(rpc, activeChannel.id)}
                onFocus={() => store.prefetchPins(rpc, activeChannel.id)}
                onClick={handleOpenPins}
                aria-label="Pinned messages"
              >
                <Icon name="Pin" className="size-3.5" />
                <span className="sr-only @md:not-sr-only">
                  Pins
                  {(activeChannel.pinnedCount ?? 0) > 0
                    ? ` (${activeChannel.pinnedCount})`
                    : ""}
                </span>
              </Button>
            ) : null}
            {route.kind === "channel" &&
            activeChannel &&
            activeChannel.kind !== "dm" ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  openChannelDetails(
                    activeChannel.kind === "private" ? "members" : "about",
                  )
                }
              >
                <Icon
                  name={activeChannel.kind === "private" ? "Users" : "Info"}
                  className="size-3.5"
                />
                <span className="sr-only @md:not-sr-only">
                  {activeChannel.kind === "private"
                    ? `Members (${activeChannel.memberUserIds.length})`
                    : "Details"}
                </span>
                {activeChannel.memberUserIds.length > 0 ? (
                  <span
                    aria-hidden="true"
                    className="hidden @lg:inline-flex -space-x-1"
                  >
                    {activeChannel.memberUserIds.slice(0, 3).map((uid) => {
                      const member = profilesById.get(uid);

                      return member?.avatarUrl ? (
                        <img
                          key={uid}
                          src={member.avatarUrl}
                          alt=""
                          className="size-4 shrink-0 rounded-md object-cover ring-1 ring-background"
                        />
                      ) : (
                        <span
                          key={uid}
                          style={avatarTintStyle(uid)}
                          className="flex size-4 shrink-0 items-center justify-center rounded-md border text-2xs font-semibold ring-1 ring-background"
                        >
                          {(member?.displayName ?? "?")
                            .trim()
                            .slice(0, 1)
                            .toUpperCase()}
                        </span>
                      );
                    })}
                  </span>
                ) : null}
              </Button>
            ) : null}
            <button
              type="button"
              aria-label="Search"
              onClick={() => setSearchOpen(true)}
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg bg-surface-recessed px-2.5 text-xs text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground ${WELL_INSET_CLASS}`}
            >
              <Icon name="Search" className="size-3.5 shrink-0" />
              <span className="sr-only @md:not-sr-only">Search</span>
              <kbd className="hidden @lg:inline rounded bg-background px-1 text-2xs font-normal text-muted-foreground">
                ⌘F
              </kbd>
            </button>
          </div>
        </header>

        {route.kind === "channel" &&
        activeChannel &&
        (activeChannel.bookmarks?.length ?? 0) > 0 ? (
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border-hairline px-4 py-1.5 text-xs">
            {(activeChannel.bookmarks ?? []).map((bm) => {
              const isHttp =
                bm.url.startsWith("https://") || bm.url.startsWith("http://");

              return isHttp ? (
                <a
                  key={bm.id}
                  href={bm.url}
                  title={bm.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-surface-recessed px-2 py-0.5 text-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover"
                >
                  {bm.emoji ? (
                    <span>{bm.emoji}</span>
                  ) : (
                    <Icon
                      name="Link"
                      className="size-3 text-muted-foreground"
                    />
                  )}
                  <span className="max-w-48 truncate">{bm.title}</span>
                </a>
              ) : (
                <span
                  key={bm.id}
                  title={bm.url}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-surface-recessed px-2 py-0.5 text-muted-foreground"
                >
                  {bm.emoji ? (
                    <span>{bm.emoji}</span>
                  ) : (
                    <Icon name="Link" className="size-3" />
                  )}
                  <span className="max-w-48 truncate">{bm.title}</span>
                </span>
              );
            })}
            {!activeChannel.archivedAt && activeChannel.kind !== "dm" ? (
              <button
                type="button"
                aria-label="Add bookmark"
                onClick={() => openChannelDetails("bookmarks")}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-recessed text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="Plus" className="size-3" />
              </button>
            ) : null}
          </div>
        ) : null}

        {bootstrapState.error != null ? (
          <LoadError
            title="Team unavailable"
            message={
              bootstrapState.error instanceof Error
                ? bootstrapState.error.message
                : "Couldn’t load Team."
            }
            onRetry={bootstrapState.invalidate}
            className="m-4"
          />
        ) : null}
        {route.kind === "threads" ? (
          <ThreadsView
            profilesById={profilesById}
            channelsById={channelsById}
            mentionHandles={mentionHandles}
            customEmojisByName={customEmojisByName}
            onOpenThread={(channelId, rootId) => {
              navigate.toPluginPanel("chat", {
                subPath: buildChannelSubPath(channelId, rootId),
              });
            }}
          />
        ) : route.kind === "import" || route.kind === "export" ? (
          <SlackImportView
            initialTab={route.kind === "export" ? "export" : "import"}
            hideTitle
          />
        ) : (
          <>
            {panelError ? (
              <div
                role="alert"
                className="mx-4 mt-3 flex items-center justify-between gap-2 rounded-lg border border-surface-destructive-border bg-surface-destructive px-3 py-2 text-xs text-destructive-text"
              >
                <span>{panelError}</span>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => setPanelError(null)}
                  className="rounded-md p-0.5 hover:bg-state-hover"
                >
                  <Icon name="X" className="size-3.5" />
                </button>
              </div>
            ) : null}

            {route.kind === "channel" &&
            activeChannelId === GENERAL_CHANNEL_ID &&
            bootstrap?.showSlackImportOffer ? (
              <div
                data-testid="slack-first-run-offer"
                className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-card"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-semibold text-foreground">
                    Migrating from Slack?
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Import your active Slack channels, threads, files, and
                    teammate directory in a few clicks. Archived chats stay
                    behind.
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPanelError(null);

                      const tx = beginBootstrapOptimistic(rpc, (current) => ({
                        ...current,
                        showSlackImportOffer: false,
                      }));

                      void rpc.call("slackImport.dismiss", {}).then(
                        () => tx.commit(),
                        (err: unknown) => {
                          tx.rollback();
                          setPanelError(
                            err instanceof Error
                              ? err.message
                              : "Could not dismiss Slack import offer",
                          );
                        },
                      );
                    }}
                  >
                    Skip — start fresh
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      navigate.toPluginPanel("chat", { subPath: "import" });
                    }}
                  >
                    Import from Slack
                  </Button>
                </div>
              </div>
            ) : null}

            {channelState.error ? (
              <LoadError
                title="Messages unavailable"
                message={channelState.error}
                onRetry={() =>
                  void store.loadChannel(rpc, activeChannelId, { force: true })
                }
                className="m-4"
              />
            ) : null}
            {(!hasBootstrap || channelState.loading) &&
            channelState.messages.length === 0 &&
            !channelState.error &&
            bootstrapState.error == null ? (
              <MessageRowsSkeleton className="flex-1 px-4 py-4" />
            ) : channelState.loaded || channelState.messages.length > 0 ? (
              <ChannelTimeline
                messages={channelState.messages}
                profilesById={profilesById}
                mentionHandles={mentionHandles}
                currentUserId={currentUserId}
                currentUserRole={bootstrap?.currentUserRole ?? "owner"}
                channelName={
                  activeChannel
                    ? channelDisplayName(
                        activeChannel,
                        profilesById,
                        currentUserId,
                      )
                    : undefined
                }
                channelTopic={
                  activeChannel?.topic ?? activeChannel?.description ?? null
                }
                isDm={activeChannel?.kind === "dm"}
                customEmojisByName={customEmojisByName}
                userGroupHandles={userGroupHandles}
                lastReadSeq={timelineLastReadSeq}
                individuallyReadMessageIds={
                  bootstrap?.individuallyReadMessageIds
                }
                highlightMessageId={highlightMessageId}
                hasMore={channelState.hasMore}
                loadingMore={channelState.loadingMore}
                onLoadMore={handleLoadMore}
                onReplyThread={handleReplyThread}
                onPrefetchThread={handlePrefetchThread}
                onToggleReaction={handleToggleReaction}
                onTogglePin={
                  activeChannel?.archivedAt ? undefined : handleTogglePin
                }
                onEditMessage={handleEditMessage}
                onDeleteMessage={handleDeleteMessage}
                onCopyLink={handleCopyLink}
              />
            ) : (
              <div className="flex-1" />
            )}

            <div className={`shrink-0 p-3 pt-1 ${COMPOSER_DOCK_FADE_CLASS}`}>
              {activeChannel?.archivedAt ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-recessed px-4 py-2.5 text-xs text-muted-foreground">
                  <span className="flex items-center gap-2">
                    <Icon name="Archive" className="size-3.5 shrink-0" />
                    <span>
                      You are viewing an archived channel (read-only).
                    </span>
                  </span>
                  {bootstrap?.currentUserRole === "owner" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setPanelError(null);
                        const channelId = activeChannel.id;

                        const tx = beginBootstrapOptimistic(rpc, (current) => {
                          const target = (current.archivedChannels ?? []).find(
                            (c) => c.id === channelId,
                          );

                          if (!target) return current;

                          return recomputeBootstrapUnreadTotals({
                            ...current,
                            channels: [
                              ...current.channels,
                              { ...target, archivedAt: null },
                            ],
                            archivedChannels: (
                              current.archivedChannels ?? []
                            ).filter((c) => c.id !== channelId),
                          });
                        });

                        void rpc.call("channels.unarchive", { channelId }).then(
                          (res) => {
                            const updated = res?.channel as
                              | ChannelSummary
                              | undefined;

                            tx.rollback();

                            if (updated) {
                              store.patchBootstrap((current) =>
                                recomputeBootstrapUnreadTotals({
                                  ...current,
                                  channels: current.channels.some(
                                    (c) => c.id === updated.id,
                                  )
                                    ? current.channels.map((c) =>
                                        c.id === updated.id ? updated : c,
                                      )
                                    : [...current.channels, updated],
                                  archivedChannels: (
                                    current.archivedChannels ?? []
                                  ).filter((c) => c.id !== updated.id),
                                }),
                              );
                            } else {
                              bootstrapState.invalidate();
                            }
                          },
                          (err: unknown) => {
                            tx.rollback();
                            setPanelError(
                              err instanceof Error
                                ? err.message
                                : "Could not unarchive channel",
                            );
                          },
                        );
                      }}
                    >
                      Unarchive channel
                    </Button>
                  ) : null}
                </div>
              ) : (
                <MessageComposer
                  key={activeChannelId + "-" + currentUserId}
                  botUserId={
                    bootstrap?.botsAvailable &&
                    activeChannel &&
                    activeChannel.kind !== "dm" &&
                    activeChannel.isMember
                      ? currentUserId
                      : undefined
                  }
                  roomMessages={channelState.messages}
                  channelId={activeChannelId}
                  placeholder={
                    activeChannel
                      ? `Message ${activeChannel.kind === "public" ? "#" : ""}${channelDisplayName(activeChannel, profilesById, currentUserId)}`
                      : "Message #general"
                  }
                  profiles={profiles}
                  channels={channels}
                  userGroups={userGroups}
                  onSend={handleSendMessage}
                  onSendWithAttachments={handleSendMessage}
                />
              )}
            </div>
          </>
        )}
      </div>

      {route.kind === "channel" && route.rootMessageId ? (
        <ThreadPane
          rootMessageId={route.rootMessageId}
          compact={compactThread}
          profiles={profiles}
          profilesById={profilesById}
          mentionHandles={mentionHandles}
          channels={allChannels}
          currentUserId={currentUserId}
          currentUserRole={bootstrap?.currentUserRole ?? "owner"}
          customEmojisByName={customEmojisByName}
          userGroupHandles={userGroupHandles}
          userGroups={userGroups}
          highlightMessageId={highlightMessageId}
          onTogglePin={activeChannel?.archivedAt ? undefined : handleTogglePin}
          onClose={() => {
            navigate.toPluginPanel("chat", {
              subPath: buildChannelSubPath(activeChannelId),
            });
          }}
          onCopyLink={handleCopyLink}
        />
      ) : null}

      <SearchModal
        open={searchOpen}
        onOpenChange={setSearchOpen}
        activeChannelId={route.kind === "channel" ? activeChannelId : null}
        profilesById={profilesById}
        channelsById={channelsById}
        onSelectResult={(channelId, targetMsgId, rootMessageId) => {
          jumpToMessage(channelId, targetMsgId, rootMessageId);
        }}
      />

      {activeChannel && activeChannel.kind !== "dm" ? (
        <Dialog open={channelDetailsOpen} onOpenChange={setChannelDetailsOpen}>
          <DialogContent className="duration-(--motion-duration-fast)">
            <DialogHeader>
              <DialogTitle>
                #
                {channelDisplayName(activeChannel, profilesById, currentUserId)}
              </DialogTitle>
            </DialogHeader>
            <div
              role="tablist"
              aria-label="Channel details sections"
              className="flex gap-1 rounded-lg bg-surface-recessed p-1 text-xs"
            >
              <button
                type="button"
                role="tab"
                aria-selected={detailsTab === "about"}
                onClick={() => setDetailsTab("about")}
                className={`flex-1 rounded-md px-2.5 py-1 font-medium transition-colors duration-(--motion-duration-fast) ${
                  detailsTab === "about"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                About
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailsTab === "bookmarks"}
                onClick={() => setDetailsTab("bookmarks")}
                className={`flex-1 rounded-md px-2.5 py-1 font-medium transition-colors duration-(--motion-duration-fast) ${
                  detailsTab === "bookmarks"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Bookmarks ({activeChannel.bookmarks?.length ?? 0})
              </button>
              {activeChannel.kind === "private" ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailsTab === "members"}
                  onClick={() => setDetailsTab("members")}
                  className={`flex-1 rounded-md px-2.5 py-1 font-medium transition-colors duration-(--motion-duration-fast) ${
                    detailsTab === "members"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Members ({activeChannel.memberUserIds.length})
                </button>
              ) : null}
            </div>
            <div className="space-y-4">
              {channelDetailsError ? (
                <p className="text-xs text-destructive-text" role="alert">
                  {channelDetailsError}
                </p>
              ) : null}
              {detailsTab === "about" ? (
                <>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const nextName = nameDraft.trim();
                      const nextTopic = topicDraft.trim() || null;
                      const nextDescription = descriptionDraft.trim() || null;
                      const channelId = activeChannel.id;

                      const canRename =
                        channelId !== GENERAL_CHANNEL_ID &&
                        nextName.length > 0 &&
                        nextName !== (activeChannel.name ?? "") &&
                        (bootstrap?.currentUserRole === "owner" ||
                          activeChannel.createdBy === currentUserId);

                      setChannelDetailsError(null);
                      setPanelError(null);
                      setChannelDetailsOpen(false);

                      const tx = beginBootstrapOptimistic(rpc, (current) => ({
                        ...current,
                        channels: current.channels.map((ch) =>
                          ch.id === channelId
                            ? {
                                ...ch,
                                topic: nextTopic,
                                description: nextDescription,
                                ...(activeChannel.kind !== "dm"
                                  ? { projectId: projectDraft }
                                  : {}),
                                ...(canRename ? { name: nextName } : {}),
                              }
                            : ch,
                        ),
                      }));

                      void rpc
                        .call("channels.update", {
                          channelId,
                          ...(canRename ? { name: nextName } : {}),
                          topic: nextTopic,
                          description: nextDescription,
                          ...(activeChannel.kind !== "dm"
                            ? { projectId: projectDraft }
                            : {}),
                        })
                        .then(
                          (res) => {
                            const updated = res?.channel as
                              | ChannelSummary
                              | undefined;

                            if (updated) {
                              tx.rollback();
                              store.patchChannelInBootstrap(
                                channelId,
                                () => updated,
                              );
                            } else {
                              tx.commit();
                            }
                          },
                          (err) => {
                            tx.rollback();
                            setPanelError(
                              err instanceof Error
                                ? err.message
                                : "Could not update channel details",
                            );
                          },
                        );
                    }}
                    className="space-y-2"
                  >
                    {activeChannel.id !== GENERAL_CHANNEL_ID &&
                    (bootstrap?.currentUserRole === "owner" ||
                      activeChannel.createdBy === currentUserId) ? (
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-muted-foreground">
                          Channel name
                        </span>
                        <Input
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                          placeholder="channel-name"
                        />
                      </label>
                    ) : null}
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        Channel topic
                      </span>
                      <Input
                        value={topicDraft}
                        onChange={(e) => setTopicDraft(e.target.value)}
                        placeholder="What this channel is for"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        Description / purpose
                      </span>
                      <Input
                        value={descriptionDraft}
                        onChange={(e) => setDescriptionDraft(e.target.value)}
                        placeholder="Optional longer description"
                      />
                    </label>
                    <ChannelProjectField
                      value={projectDraft}
                      onChange={setProjectDraft}
                    />
                    <div className="flex justify-end">
                      <Button type="submit" size="sm">
                        Save details
                      </Button>
                    </div>
                  </form>

                  {activeChannel.id !== GENERAL_CHANNEL_ID &&
                  bootstrap?.currentUserRole === "owner" ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-surface-destructive-border bg-surface-destructive p-3">
                      <span className="text-xs text-muted-foreground">
                        {activeChannel.archivedAt
                          ? "Channel is archived (read-only)."
                          : "Archive channel to hide from active list."}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const channelId = activeChannel.id;

                          const willUnarchive = Boolean(
                            activeChannel.archivedAt,
                          );

                          setChannelDetailsError(null);
                          setChannelDetailsOpen(false);

                          const tx = beginBootstrapOptimistic(
                            rpc,
                            (current) => {
                              if (willUnarchive) {
                                const target = (
                                  current.archivedChannels ?? []
                                ).find((c) => c.id === channelId);

                                if (!target) return current;

                                return recomputeBootstrapUnreadTotals({
                                  ...current,
                                  channels: [
                                    ...current.channels,
                                    { ...target, archivedAt: null },
                                  ],
                                  archivedChannels: (
                                    current.archivedChannels ?? []
                                  ).filter((c) => c.id !== channelId),
                                });
                              }

                              const target = current.channels.find(
                                (c) => c.id === channelId,
                              );

                              if (!target) return current;

                              return recomputeBootstrapUnreadTotals({
                                ...current,
                                channels: current.channels.filter(
                                  (c) => c.id !== channelId,
                                ),
                                archivedChannels: [
                                  ...(current.archivedChannels ?? []),
                                  { ...target, archivedAt: Date.now() },
                                ],
                              });
                            },
                          );

                          const req = willUnarchive
                            ? rpc.call("channels.unarchive", { channelId })
                            : rpc.call("channels.archive", { channelId });

                          void req.then(
                            (res) => {
                              const updated =
                                res && "channel" in res
                                  ? (res.channel as ChannelSummary)
                                  : undefined;

                              if (updated) {
                                tx.rollback();
                                store.patchBootstrap((current) => {
                                  if (willUnarchive) {
                                    return recomputeBootstrapUnreadTotals({
                                      ...current,
                                      channels: current.channels.some(
                                        (c) => c.id === updated.id,
                                      )
                                        ? current.channels.map((c) =>
                                            c.id === updated.id ? updated : c,
                                          )
                                        : [...current.channels, updated],
                                      archivedChannels: (
                                        current.archivedChannels ?? []
                                      ).filter((c) => c.id !== updated.id),
                                    });
                                  }

                                  return recomputeBootstrapUnreadTotals({
                                    ...current,
                                    channels: current.channels.filter(
                                      (c) => c.id !== updated.id,
                                    ),
                                    archivedChannels: [
                                      ...(
                                        current.archivedChannels ?? []
                                      ).filter((c) => c.id !== updated.id),
                                      updated,
                                    ],
                                  });
                                });
                              } else {
                                tx.commit();
                              }
                            },
                            (err: unknown) => {
                              tx.rollback();
                              setPanelError(
                                err instanceof Error
                                  ? err.message
                                  : "Could not change archive state",
                              );
                            },
                          );
                        }}
                      >
                        {activeChannel.archivedAt
                          ? "Unarchive"
                          : "Archive channel"}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : null}

              {detailsTab === "bookmarks" ? (
                <div className="space-y-3">
                  {(activeChannel.bookmarks?.length ?? 0) > 0 ? (
                    <div className="max-h-40 space-y-1.5 overflow-y-auto">
                      {(activeChannel.bookmarks ?? []).map((bm) => {
                        const removeBookmark = () => {
                          const channelId = activeChannel.id;
                          const bookmarkId = bm.id;
                          setChannelDetailsError(null);

                          const tx = beginBootstrapOptimistic(
                            rpc,
                            (current) => ({
                              ...current,
                              channels: current.channels.map((ch) =>
                                ch.id === channelId
                                  ? {
                                      ...ch,
                                      bookmarks: (ch.bookmarks ?? []).filter(
                                        (b) => b.id !== bookmarkId,
                                      ),
                                    }
                                  : ch,
                              ),
                            }),
                          );

                          void rpc
                            .call("bookmarks.delete", { bookmarkId })
                            .then(
                              () => {
                                tx.commit();
                              },
                              (err: unknown) => {
                                tx.rollback();
                                setChannelDetailsError(
                                  err instanceof Error
                                    ? err.message
                                    : "Could not remove bookmark",
                                );
                              },
                            );
                        };

                        return (
                          <ResourceContextMenu
                            key={bm.id}
                            label={bm.title}
                            shouldOpen={(event) =>
                              isContainerContextMenuTarget(event.target)
                            }
                            items={[
                              {
                                label: "Copy URL",
                                icon: "Copy",
                                onSelect: () => {
                                  void experimental_copyToClipboard({
                                    text: bm.url,
                                  });
                                },
                              },
                              ...(!activeChannel.archivedAt
                                ? [
                                    { kind: "separator" as const },
                                    {
                                      label: "Remove bookmark",
                                      icon: "Trash2" as const,
                                      tone: "destructive" as const,
                                      onSelect: removeBookmark,
                                    },
                                  ]
                                : []),
                            ]}
                          >
                            <div className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs">
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium text-foreground">
                                  {bm.emoji ? `${bm.emoji} ` : ""}
                                  {bm.title}
                                </p>
                                <p className="truncate text-caption text-muted-foreground">
                                  {bm.url}
                                </p>
                              </div>
                              <button
                                type="button"
                                className="shrink-0 text-muted-foreground hover:text-destructive-text"
                                onClick={removeBookmark}
                              >
                                Remove
                              </button>
                            </div>
                          </ResourceContextMenu>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="py-2 text-xs text-muted-foreground">
                      No bookmarks saved yet.
                    </p>
                  )}
                  {!activeChannel.archivedAt ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const channelId = activeChannel.id;
                        const title = bookmarkTitleDraft.trim();
                        const url = bookmarkUrlDraft.trim();

                        if (!title || !url) return;
                        const tempId = `optimistic_bm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;

                        const tempBookmark: ChannelBookmark = {
                          id: tempId,
                          channelId,
                          title,
                          url,
                          emoji: null,
                          kind: "link",
                          createdBy: currentUserId,
                          createdAt: Date.now(),
                        };

                        setChannelDetailsError(null);
                        setBookmarkTitleDraft("");
                        setBookmarkUrlDraft("");

                        const tx = beginBootstrapOptimistic(rpc, (current) => ({
                          ...current,
                          channels: current.channels.map((ch) =>
                            ch.id === channelId
                              ? {
                                  ...ch,
                                  bookmarks: [
                                    ...(ch.bookmarks ?? []),
                                    tempBookmark,
                                  ],
                                }
                              : ch,
                          ),
                        }));

                        void rpc
                          .call("bookmarks.create", {
                            channelId,
                            title,
                            url,
                          })
                          .then(
                            (res) => {
                              const bookmark = res?.bookmark as
                                | ChannelBookmark
                                | undefined;

                              tx.rollback();

                              if (bookmark) {
                                store.patchChannelInBootstrap(
                                  channelId,
                                  (ch) => ({
                                    ...ch,
                                    bookmarks: [
                                      ...(ch.bookmarks ?? []).filter(
                                        (b) => b.id !== bookmark.id,
                                      ),
                                      bookmark,
                                    ],
                                  }),
                                );
                              } else {
                                bootstrapState.invalidate();
                              }
                            },
                            (err: unknown) => {
                              tx.rollback();
                              setBookmarkTitleDraft((prev) => prev || title);
                              setBookmarkUrlDraft((prev) => prev || url);
                              setChannelDetailsError(
                                err instanceof Error
                                  ? err.message
                                  : "Could not add bookmark",
                              );
                            },
                          );
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <Input
                        value={bookmarkTitleDraft}
                        onChange={(e) => setBookmarkTitleDraft(e.target.value)}
                        placeholder="Bookmark title"
                        className="h-8 text-xs"
                      />
                      <Input
                        value={bookmarkUrlDraft}
                        onChange={(e) => setBookmarkUrlDraft(e.target.value)}
                        placeholder="https://..."
                        className="h-8 text-xs"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        variant="outline"
                        disabled={
                          bookmarkTitleDraft.trim().length === 0 ||
                          bookmarkUrlDraft.trim().length === 0
                        }
                      >
                        Add
                      </Button>
                    </form>
                  ) : null}
                </div>
              ) : null}

              {detailsTab === "members" && activeChannel.kind === "private" ? (
                <div className="space-y-2">
                  <div className="max-h-36 space-y-1 overflow-y-auto">
                    {activeChannel.memberUserIds.map((uid) => {
                      const member = profilesById.get(uid);

                      return (
                        <div
                          key={uid}
                          className="flex items-center justify-between text-xs"
                        >
                          <span className="font-medium text-foreground">
                            {member?.displayName ?? uid}
                          </span>
                          <span className="text-muted-foreground">
                            @{member?.handle ?? uid}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {activeChannel.audienceLocked ? (
                    <p className="text-xs text-muted-foreground">
                      Audience locked — imported Slack group DM.
                    </p>
                  ) : invitableMembers.length > 0 ? (
                    <div className="space-y-1.5 pt-2">
                      <p className="text-xs font-medium text-muted-foreground">
                        Add teammates
                      </p>
                      <div className="max-h-32 space-y-1 overflow-y-auto">
                        {invitableMembers.map((member) => (
                          <div
                            key={member.userId}
                            className="flex items-center justify-between rounded-md border border-border px-2.5 py-1.5 text-xs"
                          >
                            <span>
                              <span className="font-medium text-foreground">
                                {member.displayName}
                              </span>{" "}
                              <span className="text-muted-foreground">
                                @{member.handle}
                              </span>
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const channelId = activeChannel.id;
                                const userId = member.userId;
                                setChannelDetailsError(null);

                                const tx = beginBootstrapOptimistic(
                                  rpc,
                                  (current) => ({
                                    ...current,
                                    channels: current.channels.map((ch) =>
                                      ch.id === channelId
                                        ? {
                                            ...ch,
                                            memberUserIds:
                                              ch.memberUserIds.includes(userId)
                                                ? ch.memberUserIds
                                                : [...ch.memberUserIds, userId],
                                          }
                                        : ch,
                                    ),
                                  }),
                                );

                                void rpc
                                  .call("channels.inviteMember", {
                                    channelId,
                                    userId,
                                  })
                                  .then(
                                    (res) => {
                                      const updated = res?.channel as
                                        | ChannelSummary
                                        | undefined;

                                      if (updated) {
                                        tx.rollback();
                                        store.patchChannelInBootstrap(
                                          channelId,
                                          () => updated,
                                        );
                                      } else {
                                        tx.commit();
                                      }
                                    },
                                    (err) => {
                                      tx.rollback();
                                      setChannelDetailsError(
                                        err instanceof Error
                                          ? err.message
                                          : "Could not add teammate",
                                      );
                                    },
                                  );
                              }}
                            >
                              Add
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setChannelDetailsOpen(false)}
              >
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {activeChannel ? (
        <Dialog open={pinsOpen} onOpenChange={setPinsOpen}>
          <DialogContent className="duration-(--motion-duration-fast)">
            <DialogHeader>
              <DialogTitle>
                Pinned messages ({pinnedMessages.length})
              </DialogTitle>
            </DialogHeader>
            <div className="max-h-96 space-y-2 overflow-y-auto">
              {pinsState.error ? (
                <LoadError
                  title="Pinned messages unavailable"
                  message={pinsState.error}
                  onRetry={() =>
                    void store.loadPins(rpc, activeChannelId, { force: true })
                  }
                />
              ) : null}
              {pinsState.loading && pinnedMessages.length === 0 ? (
                <PinnedMessagesSkeleton />
              ) : pinnedMessages.length === 0 && !pinsState.error ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  No pinned messages in this conversation yet.
                </p>
              ) : (
                pinnedMessages.map((msg) => {
                  const author = profilesById.get(msg.authorUserId);

                  return (
                    <ResourceContextMenu
                      key={msg.id}
                      label="Pinned message"
                      shouldOpen={(event) =>
                        isContainerContextMenuTarget(event.target)
                      }
                      items={[
                        {
                          label: "Jump to message",
                          icon: "ArrowUpRight",
                          onSelect: () => {
                            setPinsOpen(false);
                            jumpToMessage(
                              msg.channelId,
                              msg.id,
                              msg.parentMessageId,
                            );
                          },
                        },
                        ...(msg.body
                          ? [
                              {
                                label: "Copy message",
                                icon: "Copy" as const,
                                onSelect: () => {
                                  void experimental_copyToClipboard({
                                    text: msg.body,
                                  });
                                },
                              },
                            ]
                          : []),
                        ...(!activeChannel.archivedAt
                          ? [
                              { kind: "separator" as const },
                              {
                                label: "Unpin",
                                icon: "PinOff" as const,
                                onSelect: () => handleTogglePin(msg.id, false),
                              },
                            ]
                          : []),
                      ]}
                    >
                      <div className="space-y-1.5 rounded-xl border border-border bg-card p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-foreground">
                            {author?.displayName ?? msg.authorUserId}
                          </span>
                          <span className="text-caption tabular-nums text-muted-foreground">
                            {new Date(msg.createdAt).toLocaleString()}
                          </span>
                        </div>
                        <div className="prose-sm max-w-none text-foreground">
                          <ChatMarkdown
                            content={msg.body || "(attachment)"}
                            mentionHandles={mentionHandles}
                            customEmojisByName={customEmojisByName}
                          />
                        </div>
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setPinsOpen(false);
                              jumpToMessage(
                                msg.channelId,
                                msg.id,
                                msg.parentMessageId,
                              );
                            }}
                          >
                            Jump
                          </Button>
                          {!activeChannel.archivedAt ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => handleTogglePin(msg.id, false)}
                            >
                              Unpin
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    </ResourceContextMenu>
                  );
                })
              )}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function useTeamChatPaletteItems(
  query: string,
): readonly ExperimentalPluginPaletteItem[] {
  const navigate = experimental_useAppNavigate();
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getChatStore(rpc);
  const bootstrapState = useTeamChatBootstrap();
  const bootstrap = bootstrapState.data;
  const { profilesById } = bootstrapState.derived;

  return useMemo(() => {
    if (!bootstrap) return [];

    const q = query.trim().toLowerCase();
    const items: ExperimentalPluginPaletteItem[] = [];

    for (const channel of bootstrap.channels) {
      const label = channelDisplayName(
        channel,
        profilesById,
        bootstrap.currentUserId,
      );

      if (q && !label.toLowerCase().includes(q)) continue;

      items.push({
        id: `team-chat:channel:${channel.id}`,
        title: channel.kind === "dm" ? `DM: ${label}` : `#${label}`,
        subtitle: channel.topic ?? undefined,
        section: "Team Chat",
        badgeCount: channel.unreadCount > 0 ? channel.unreadCount : undefined,
        icon: channel.kind === "private" ? "Lock" : "MessageSquare",
        run: () => {
          navigate.toPluginPanel("chat", {
            subPath: buildChannelSubPath(channel.id),
          });
        },
      });
    }

    for (const member of bootstrap.profiles) {
      if (member.userId === bootstrap.currentUserId) continue;

      if ((member.source ?? "omnyo") !== "omnyo" || member.revokedAt) continue;

      if (
        q &&
        !member.displayName.toLowerCase().includes(q) &&
        !member.handle.toLowerCase().includes(q)
      ) {
        continue;
      }

      items.push({
        id: `team-chat:dm:${member.userId}`,
        title: `Message ${member.displayName}`,
        subtitle: `@${member.handle}`,
        section: "Teammates",
        icon: "UserRound",
        run: () => {
          const existing = bootstrap.channels.find(
            (ch) =>
              ch.kind === "dm" &&
              !ch.isGroupDm &&
              ch.dmPeerUserId === member.userId,
          );

          if (existing) {
            navigate.toPluginPanel("chat", {
              subPath: buildChannelSubPath(existing.id),
            });

            return;
          }

          const tempId = `optimistic_dm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const now = Date.now();

          const optimisticDm: ChannelSummary = {
            id: tempId,
            kind: "dm",
            slug: null,
            name: null,
            topic: null,
            createdBy: bootstrap.currentUserId,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            isMember: true,
            muted: false,
            lastReadSeq: 0,
            latestSeq: 0,
            unreadCount: 0,
            mentionUnreadCount: 0,
            dmPeerUserId: member.userId,
            memberUserIds: [bootstrap.currentUserId, member.userId],
          };

          const tx = beginBootstrapOptimistic(rpc, (current) => ({
            ...current,
            channels: [...current.channels, optimisticDm],
          }));

          store.seedOptimisticChannel(optimisticDm);
          navigate.toPluginPanel("chat", {
            subPath: buildChannelSubPath(tempId),
          });

          const pendingDm = rpc
            .call("channels.openDm", {
              peerUserId: member.userId,
              peerProfile: member,
            })
            .then(
              ({ channel }) => {
                tx.rollback();
                const wasViewing = store.getActiveViewedChannelId() === tempId;
                store.migrateOptimisticChannel(tempId, channel);

                if (wasViewing) {
                  navigate.toPluginPanel("chat", {
                    subPath: buildChannelSubPath(channel.id),
                  });
                }

                return channel.id;
              },
              (err: unknown) => {
                tx.rollback();
                store.rollbackOptimisticChannel(tempId);

                if (store.getActiveViewedChannelId() === tempId) {
                  navigate.toPluginPanel("chat", {
                    subPath: buildChannelSubPath(GENERAL_CHANNEL_ID),
                  });
                }

                throw err;
              },
            );

          store.registerPendingChannel(tempId, pendingDm);
          void pendingDm.catch(() => undefined);
        },
      });
    }

    if (
      bootstrap.currentUserRole === "owner" &&
      (!q || "import from slack migrate".includes(q))
    ) {
      items.push({
        id: "team-chat:slack-import",
        title: "Import from Slack",
        subtitle: "Migrate active channels, history, and team invites",
        section: "Team Chat",
        icon: "ExternalLink",
        run: () => {
          navigate.toPluginPanel("chat", { subPath: "import" });
        },
      });
    }

    if (
      bootstrap.currentUserRole === "owner" &&
      (!q || "export team chat slack zip download backup".includes(q))
    ) {
      items.push({
        id: "team-chat:slack-export",
        title: "Export Team Chat (Slack ZIP)",
        subtitle: "Download a Slack-compatible export ZIP of this workspace",
        section: "Team Chat",
        icon: "Download",
        run: () => {
          navigate.toPluginPanel("chat", { subPath: "export" });
        },
      });
    }

    return items;
  }, [bootstrap, navigate, profilesById, query, rpc, store]);
}

function TeamChatSlackImportSettingsSection() {
  const navigate = experimental_useAppNavigate();
  const bootstrapState = useTeamChatBootstrap();
  const bootstrap = bootstrapState.data;

  if (bootstrap && bootstrap.currentUserRole !== "owner") {
    return (
      <p className="text-xs text-muted-foreground">
        Only the workspace owner can import Slack workspace exports.
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-muted-foreground">
        Upload a Slack Workspace Export .zip to import active channels, threads,
        files, and team invite links.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          navigate.toPluginPanel("chat", { subPath: "import" });
        }}
      >
        Open Slack Importer
      </Button>
    </div>
  );
}

function TeamChatSlackImportEmbedded() {
  return <SlackImportView initialTab="import" hideTitle />;
}

function ChatPresence() {
  const { data, error } = useTeamChatBootstrap();
  const connection = useRealtimeConnectionState();
  const ids = useOnlineUserIds(data?.onlineUserIds);
  const known = connection === "connected" && data && !error;
  const online = known && ids.includes(data.currentUserId);

  const label = !known
    ? "Chat status unavailable"
    : online
      ? "Online in Team Chat"
      : "Offline in Team Chat";

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`size-2 rounded-full ring-1 ring-sidebar ${online ? "bg-success" : known ? "border border-muted-foreground bg-sidebar" : "bg-muted-foreground/50"}`}
    />
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_sidebarFooterCard({
    id: "presence",
    component: ChatPresence,
  });
  app.slots.experimental_needsYouSource({
    id: "mentions-and-dms",
    useItems: useTeamNeedsYouItems,
  });
  app.slots.navPanel({
    id: "chat",
    title: "Team Chat",
    icon: NAVIGATION_ICONS.team,
    path: "chat",
    experimental_railPlacement: "primary",
    experimental_useBadge: useTeamChatBadge,
    experimental_sidebar: ChatSidebar,
    component: TeamChatPanel,
  });

  app.slots.settingsSection({
    id: "slack-import",
    title: "Import from Slack",
    description:
      "Migrate active Slack channels, threads, attachments, and teammates into Team Chat.",
    component: TeamChatSlackImportSettingsSection,
  });

  app.slots.settingsSection({
    id: "slack-import-embedded",
    experimental_page: "onboarding",
    title: "Import from Slack",
    component: TeamChatSlackImportEmbedded,
  });

  app.slots.experimental_appOverlay({
    id: "realtime",
    component: TeamChatRealtimeOverlay,
  });

  app.commands.register({
    id: "open-chat",
    title: "Open Team Chat",
    defaultShortcut: { key: "m", mod: true, shift: true },
    run: () => {
      triggerOpenTeamChat();
    },
  });

  app.commands.experimental_registerPaletteProvider({
    id: "team-chat-jump",
    useItems: useTeamChatPaletteItems,
  });
});
