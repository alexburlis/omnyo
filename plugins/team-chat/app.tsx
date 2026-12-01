import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  useRpc,
  type ExperimentalPluginPaletteItem,
  type PluginNavPanelProps,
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
import {
  GENERAL_CHANNEL_ID,
  teamChatRpcContract,
  type MessageSummary,
} from "./contract";
import { ChannelTimeline } from "./app/ChannelTimeline";
import { ChatSidebar } from "./app/ChatSidebar";
import { MessageComposer } from "./app/MessageComposer";
import { SearchModal } from "./app/SearchModal";
import { SlackImportView } from "./app/SlackImportView";
import {
  TeamChatRealtimeOverlay,
  scheduleBootstrapInvalidate,
  subscribeChatRealtimeEvent,
  triggerOpenTeamChat,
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
  const navigate = experimental_useAppNavigate();
  const bootstrapState = useTeamChatBootstrap();
  const bootstrap = bootstrapState.data;
  const route = parseTeamChatSubPath(subPath);
  const highlightMessageId = useReactiveMsgQueryParam(subPath);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const compactThread = useContainerCompactThread(containerRef);
  const [searchOpen, setSearchOpen] = useState(false);
  const [channelDetailsOpen, setChannelDetailsOpen] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const [channelDetailsBusy, setChannelDetailsBusy] = useState(false);

  const [channelDetailsError, setChannelDetailsError] = useState<string | null>(
    null,
  );

  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const [initialLastReadSeqByChannel, setInitialLastReadSeqByChannel] =
    useState<{ channelId: string; seq: number } | null>(null);

  const profiles = useMemo(
    () => bootstrap?.profiles ?? [],
    [bootstrap?.profiles],
  );

  const profilesById = useMemo(
    () => new Map(profiles.map((p) => [p.userId, p])),
    [profiles],
  );

  const channels = useMemo(
    () => bootstrap?.channels ?? [],
    [bootstrap?.channels],
  );

  const channelsById = useMemo(
    () => new Map(channels.map((channel) => [channel.id, channel])),
    [channels],
  );

  const activeChannelId =
    route.kind === "channel" ? route.channelId : GENERAL_CHANNEL_ID;

  const activeChannel = channels.find((c) => c.id === activeChannelId) ?? null;
  const activeChannelRef = useRef(activeChannel);
  activeChannelRef.current = activeChannel;

  const invalidateBootstrapRef = useRef(bootstrapState.invalidate);
  invalidateBootstrapRef.current = bootstrapState.invalidate;
  const routeKindRef = useRef(route.kind);
  routeKindRef.current = route.kind;
  const activeChannelIdRef = useRef(activeChannelId);
  activeChannelIdRef.current = activeChannelId;
  const messagesInFlightRef = useRef(false);
  const messagesReloadQueuedRef = useRef(false);

  const loadMessagesRef = useRef<
    (options?: { silent?: boolean }) => Promise<void>
  >(async () => {});

  const loadMessages = useCallback(
    async (options?: { silent?: boolean }) => {
      if (route.kind !== "channel") return;

      if (messagesInFlightRef.current) {
        messagesReloadQueuedRef.current = true;

        return;
      }

      const requestedChannelId = activeChannelId;
      messagesInFlightRef.current = true;

      if (!options?.silent) {
        setLoadingMessages(true);
      }

      try {
        const currentChannel = activeChannelRef.current;

        if (
          currentChannel &&
          currentChannel.id === requestedChannelId &&
          !currentChannel.isMember &&
          currentChannel.kind === "public"
        ) {
          await rpc.call("channels.join", { channelId: requestedChannelId });
        }

        const res = await rpc.call("messages.list", {
          channelId: requestedChannelId,
          limit: 50,
        });

        if (
          routeKindRef.current !== "channel" ||
          activeChannelIdRef.current !== requestedChannelId
        ) {
          return;
        }

        setMessages(res.messages);
        setHasMore(res.hasMore);
        setInitialLastReadSeqByChannel((prev) =>
          prev?.channelId === requestedChannelId
            ? prev
            : { channelId: requestedChannelId, seq: res.channel.lastReadSeq },
        );

        if (res.channel.latestSeq > res.channel.lastReadSeq) {
          await rpc.call("reads.mark", {
            channelId: requestedChannelId,
            seq: res.channel.latestSeq,
          });
          scheduleBootstrapInvalidate(() => invalidateBootstrapRef.current());
        }
      } catch {
        if (
          !options?.silent &&
          activeChannelIdRef.current === requestedChannelId
        ) {
          setMessages([]);
          setHasMore(false);
        }
      } finally {
        messagesInFlightRef.current = false;

        if (activeChannelIdRef.current === requestedChannelId) {
          setLoadingMessages(false);
        }

        if (messagesReloadQueuedRef.current) {
          messagesReloadQueuedRef.current = false;
          void loadMessagesRef.current({ silent: true });
        }
      }
    },
    [activeChannelId, route.kind, rpc],
  );

  loadMessagesRef.current = loadMessages;

  useEffect(() => {
    messagesReloadQueuedRef.current = false;

    if (route.kind === "channel") {
      setInitialLastReadSeqByChannel((prev) =>
        prev?.channelId === activeChannelId ? prev : null,
      );
      void loadMessages();
    }
  }, [activeChannelId, loadMessages, route.kind]);

  useEffect(
    () =>
      subscribeChatRealtimeEvent((event) => {
        if (event.type === "read.updated") {
          return;
        }

        if (
          route.kind === "channel" &&
          (event.type === "reconcile" || event.channelId === activeChannelId)
        ) {
          void loadMessages({ silent: true });
        }
      }),
    [activeChannelId, loadMessages, route.kind],
  );

  const handleLoadMore = async () => {
    const oldestSeq = messages[0]?.seq;

    if (!oldestSeq || loadingMore) return;
    setLoadingMore(true);

    try {
      const res = await rpc.call("messages.list", {
        channelId: activeChannelId,
        beforeSeq: oldestSeq,
        limit: 50,
      });

      setMessages((prev) => [...res.messages, ...prev]);
      setHasMore(res.hasMore);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleCopyLink = (messageId: string, rootMessageId?: string) => {
    if (typeof window === "undefined") return;
    const sub = buildChannelSubPath(activeChannelId, rootMessageId);
    const url = `${window.location.origin}/plugins/team-chat/chat/${sub}?msg=${encodeURIComponent(messageId)}`;
    void navigator.clipboard?.writeText(url).catch(() => undefined);
  };

  const timelineLastReadSeq =
    initialLastReadSeqByChannel?.channelId === activeChannelId
      ? initialLastReadSeqByChannel.seq
      : (activeChannel?.lastReadSeq ?? 0);

  const invitableMembers =
    activeChannel && !activeChannel.audienceLocked
      ? profiles.filter(
          (profile) =>
            (profile.source ?? "omnyo") === "omnyo" &&
            !profile.revokedAt &&
            !activeChannel.memberUserIds.includes(profile.userId),
        )
      : [];

  return (
    <div
      ref={containerRef}
      data-testid="team-chat-panel"
      className="flex min-h-0 flex-1 overflow-hidden"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-foreground">
              {route.kind === "threads"
                ? "Threads"
                : route.kind === "import"
                  ? "Import from Slack"
                  : activeChannel
                    ? `${activeChannel.kind === "public" ? "#" : ""}${channelDisplayName(activeChannel, profilesById)}`
                    : "#general"}
            </h1>
            {route.kind === "channel" && activeChannel?.topic ? (
              <p className="truncate text-xs text-muted-foreground">
                {activeChannel.topic}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {route.kind === "channel" &&
            activeChannel &&
            activeChannel.kind !== "dm" ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setTopicDraft(activeChannel.topic ?? "");
                  setChannelDetailsError(null);
                  setChannelDetailsOpen(true);
                }}
              >
                {activeChannel.kind === "private"
                  ? `Members (${activeChannel.memberUserIds.length})`
                  : "Topic"}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setSearchOpen(true)}
            >
              <Icon name="Search" className="mr-1.5 size-3.5" />
              Search
            </Button>
          </div>
        </header>

        {route.kind === "threads" ? (
          <ThreadsView
            profilesById={profilesById}
            channelsById={channelsById}
            onOpenThread={(channelId, rootId) => {
              navigate.toPluginPanel("chat", {
                subPath: buildChannelSubPath(channelId, rootId),
              });
            }}
          />
        ) : route.kind === "import" ? (
          <SlackImportView />
        ) : (
          <>
            {route.kind === "channel" &&
            activeChannelId === GENERAL_CHANNEL_ID &&
            bootstrap?.showSlackImportOffer ? (
              <div
                data-testid="slack-first-run-offer"
                className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4"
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
                      void rpc
                        .call("slackImport.dismiss", {})
                        .then(() => bootstrapState.invalidate());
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

            {loadingMessages && messages.length === 0 ? (
              <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                Loading messages…
              </div>
            ) : (
              <ChannelTimeline
                messages={messages}
                profilesById={profilesById}
                currentUserId={bootstrap?.currentUserId ?? "local-owner"}
                currentUserRole={bootstrap?.currentUserRole ?? "owner"}
                lastReadSeq={timelineLastReadSeq}
                highlightMessageId={highlightMessageId}
                hasMore={hasMore}
                loadingMore={loadingMore}
                onLoadMore={() => {
                  void handleLoadMore();
                }}
                onReplyThread={(rootId) => {
                  navigate.toPluginPanel("chat", {
                    subPath: buildChannelSubPath(activeChannelId, rootId),
                  });
                }}
                onToggleReaction={(messageId, emoji) => {
                  void rpc
                    .call("reactions.toggle", { messageId, emoji })
                    .then(() => loadMessages({ silent: true }));
                }}
                onEditMessage={async (messageId, body) => {
                  await rpc.call("messages.edit", { messageId, body });
                  await loadMessages({ silent: true });
                }}
                onDeleteMessage={async (messageId) => {
                  await rpc.call("messages.delete", { messageId });
                  await loadMessages({ silent: true });
                }}
                onCopyLink={handleCopyLink}
              />
            )}

            <div className="shrink-0 p-3 pt-1">
              <MessageComposer
                channelId={activeChannelId}
                placeholder={
                  activeChannel
                    ? `Message ${activeChannel.kind === "public" ? "#" : ""}${channelDisplayName(activeChannel, profilesById)}`
                    : "Message #general"
                }
                profiles={profiles}
                channels={channels}
                onSend={async ({ body, attachmentIds }) => {
                  await rpc.call("messages.send", {
                    channelId: activeChannelId,
                    body,
                    attachmentIds,
                  });
                  await loadMessages({ silent: true });
                }}
              />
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
          channels={channels}
          currentUserId={bootstrap?.currentUserId ?? "local-owner"}
          currentUserRole={bootstrap?.currentUserRole ?? "owner"}
          highlightMessageId={highlightMessageId}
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
        profilesById={profilesById}
        channelsById={channelsById}
        onSelectResult={(channelId, targetMsgId, rootMessageId) => {
          const targetSubPath = buildChannelSubPath(channelId, rootMessageId);

          if (navigate.experimental_navigateToPath) {
            navigate.experimental_navigateToPath(
              `/plugins/team-chat/chat/${targetSubPath}?msg=${encodeURIComponent(targetMsgId)}`,
            );
          } else {
            navigate.toPluginPanel("chat", {
              subPath: targetSubPath,
            });
          }
        }}
      />

      {activeChannel && activeChannel.kind !== "dm" ? (
        <Dialog open={channelDetailsOpen} onOpenChange={setChannelDetailsOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                #{channelDisplayName(activeChannel, profilesById)}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              {channelDetailsError ? (
                <p className="text-xs text-destructive" role="alert">
                  {channelDetailsError}
                </p>
              ) : null}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  setChannelDetailsBusy(true);
                  setChannelDetailsError(null);
                  void rpc
                    .call("channels.update", {
                      channelId: activeChannel.id,
                      topic: topicDraft.trim() || null,
                    })
                    .then(() => {
                      bootstrapState.invalidate();
                      setChannelDetailsOpen(false);
                    })
                    .catch((err) => {
                      setChannelDetailsError(
                        err instanceof Error
                          ? err.message
                          : "Could not update channel topic",
                      );
                    })
                    .finally(() => setChannelDetailsBusy(false));
                }}
                className="space-y-2"
              >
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
                <div className="flex justify-end">
                  <Button type="submit" size="sm" disabled={channelDetailsBusy}>
                    Save topic
                  </Button>
                </div>
              </form>

              {activeChannel.kind === "private" ? (
                <div className="space-y-2 border-t border-border pt-3">
                  <p className="text-xs font-medium text-muted-foreground">
                    Channel members ({activeChannel.memberUserIds.length})
                  </p>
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
                              disabled={channelDetailsBusy}
                              onClick={() => {
                                setChannelDetailsBusy(true);
                                setChannelDetailsError(null);
                                void rpc
                                  .call("channels.inviteMember", {
                                    channelId: activeChannel.id,
                                    userId: member.userId,
                                  })
                                  .then(() => {
                                    bootstrapState.invalidate();
                                  })
                                  .catch((err) => {
                                    setChannelDetailsError(
                                      err instanceof Error
                                        ? err.message
                                        : "Could not add teammate",
                                    );
                                  })
                                  .finally(() => setChannelDetailsBusy(false));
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
    </div>
  );
}

function useTeamChatPaletteItems(
  query: string,
): readonly ExperimentalPluginPaletteItem[] {
  const navigate = experimental_useAppNavigate();
  const rpc = useRpc<typeof teamChatRpcContract>();
  const bootstrapState = useTeamChatBootstrap();
  const bootstrap = bootstrapState.data;

  return useMemo(() => {
    if (!bootstrap) return [];

    const profilesById = new Map(bootstrap.profiles.map((p) => [p.userId, p]));
    const q = query.trim().toLowerCase();
    const items: ExperimentalPluginPaletteItem[] = [];

    for (const channel of bootstrap.channels) {
      const label = channelDisplayName(channel, profilesById);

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
        run: async () => {
          const { channel } = await rpc.call("channels.openDm", {
            peerUserId: member.userId,
            peerProfile: member,
          });

          bootstrapState.invalidate();
          navigate.toPluginPanel("chat", {
            subPath: buildChannelSubPath(channel.id),
          });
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

    return items;
  }, [bootstrap, bootstrapState, navigate, query, rpc]);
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

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "chat",
    title: "Team Chat",
    icon: "MessageSquare",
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
