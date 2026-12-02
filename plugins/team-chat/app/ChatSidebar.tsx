import { useMemo, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_useAppNavigate,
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
import { GENERAL_CHANNEL_ID, teamChatRpcContract } from "../contract";
import {
  beginBootstrapOptimistic,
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

export function ChatSidebar({
  subPath,
  onNavigate,
}: ExperimentalPluginNavPanelSidebarProps) {
  const navigate = experimental_useAppNavigate();
  const rpc = useRpc<typeof teamChatRpcContract>();
  const bootstrapState = useTeamChatBootstrap();
  const teamMeState = useTeamMeResource();
  const bootstrap = bootstrapState.data;
  const teamMe = teamMeState.data;
  const route = parseTeamChatSubPath(subPath);

  const onlineUserIds = useOnlineUserIds(bootstrap?.onlineUserIds ?? []);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);

  const [createOpen, setCreateOpen] = useState(false);
  const [dmOpen, setDmOpen] = useState(false);

  const [selectedGroupDmMembers, setSelectedGroupDmMembers] = useState<
    string[]
  >([]);

  const [newName, setNewName] = useState("");
  const [newTopic, setNewTopic] = useState("");
  const [newKind, setNewKind] = useState<"public" | "private">("public");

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

  const profilesById = useMemo(
    () => new Map((bootstrap?.profiles ?? []).map((p) => [p.userId, p])),
    [bootstrap?.profiles],
  );

  const currentUserId = bootstrap?.currentUserId;
  const channels = bootstrap?.channels ?? [];
  const archivedChannels = bootstrap?.archivedChannels ?? [];
  const regularChannels = channels.filter((c) => c.kind !== "dm");
  const dmChannels = channels.filter((c) => c.kind === "dm");

  const teammates = (bootstrap?.profiles ?? []).filter(
    (p) =>
      p.userId !== bootstrap?.currentUserId &&
      !p.revokedAt &&
      (p.source ?? "omnyo") === "omnyo",
  );

  const openRoute = (nextSubPath: string) => {
    navigate.toPluginPanel("chat", { subPath: nextSubPath });
    onNavigate();
  };

  const handleSelectChannel = (channelId: string, isMember: boolean) => {
    setSidebarError(null);
    openRoute(buildChannelSubPath(channelId));

    if (!isMember) {
      const tx = beginBootstrapOptimistic(rpc, (current) => ({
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

      void rpc.call("channels.join", { channelId }).then(
        () => tx.commit(bootstrapState.invalidate),
        (err: unknown) => {
          tx.rollback();
          setSidebarError(
            err instanceof Error ? err.message : "Failed to join channel",
          );
        },
      );
    }
  };

  const handleCreateChannel = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = newName.trim();

    if (!trimmedName) return;
    const kind = newKind;
    const topic = newTopic.trim() || null;
    const members = [...selectedPrivateMembers];
    const currentUserId = bootstrap?.currentUserId ?? "local-owner";
    const tempId = `optimistic_ch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();

    setSidebarError(null);
    setCreateOpen(false);
    setNewName("");
    setNewTopic("");
    setNewKind("public");
    setSelectedPrivateMembers([]);

    const tx = beginBootstrapOptimistic(rpc, (current) => ({
      ...current,
      channels: [
        ...current.channels,
        {
          id: tempId,
          kind,
          slug: trimmedName.toLowerCase().replace(/[^a-z0-9-]+/gu, "-"),
          name: trimmedName,
          topic,
          createdBy: current.currentUserId,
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
              ? [...new Set([current.currentUserId, ...members])]
              : [currentUserId],
        },
      ],
    }));

    void rpc
      .call("channels.create", {
        kind,
        name: trimmedName,
        ...(topic ? { topic } : {}),
        ...(kind === "private" && members.length > 0
          ? { memberUserIds: members }
          : {}),
      })
      .then(
        ({ channel }) => {
          const replaceTx = beginBootstrapOptimistic(rpc, (current) => ({
            ...current,
            channels: current.channels.map((ch) =>
              ch.id === tempId ? channel : ch,
            ),
          }));

          tx.rollback();
          replaceTx.commit(bootstrapState.invalidate);
          openRoute(buildChannelSubPath(channel.id));
        },
        (err: unknown) => {
          tx.rollback();
          setSidebarError(
            err instanceof Error ? err.message : "Failed to create channel",
          );
        },
      );
  };

  const handleOpenDm = (peerUserId: string) => {
    setSidebarError(null);
    setDmOpen(false);
    const existing = dmChannels.find((ch) => ch.dmPeerUserId === peerUserId);

    if (existing) {
      openRoute(buildChannelSubPath(existing.id));

      return;
    }

    const peer = profilesById.get(peerUserId);
    const tempId = `optimistic_dm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();

    const tx = beginBootstrapOptimistic(rpc, (current) => ({
      ...current,
      channels: [
        ...current.channels,
        {
          id: tempId,
          kind: "dm",
          slug: null,
          name: null,
          topic: null,
          createdBy: current.currentUserId,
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
          memberUserIds: [current.currentUserId, peerUserId],
        },
      ],
    }));

    void rpc
      .call("channels.openDm", {
        peerUserId,
        ...(peer ? { peerProfile: peer } : {}),
      })
      .then(
        ({ channel }) => {
          const replaceTx = beginBootstrapOptimistic(rpc, (current) => ({
            ...current,
            channels: current.channels.map((ch) =>
              ch.id === tempId ? channel : ch,
            ),
          }));

          tx.rollback();
          replaceTx.commit(bootstrapState.invalidate);
          openRoute(buildChannelSubPath(channel.id));
        },
        (err: unknown) => {
          tx.rollback();
          setSidebarError(
            err instanceof Error
              ? err.message
              : "Failed to open direct message",
          );
        },
      );
  };

  const handleOpenGroupDm = () => {
    if (selectedGroupDmMembers.length < 2) {
      if (selectedGroupDmMembers.length === 1 && selectedGroupDmMembers[0]) {
        handleOpenDm(selectedGroupDmMembers[0]);
      }

      return;
    }

    const memberIds = [...selectedGroupDmMembers];

    setSidebarError(null);
    setDmOpen(false);
    setSelectedGroupDmMembers([]);

    void rpc
      .call("channels.openGroupDm", {
        memberUserIds: memberIds,
      })
      .then(
        ({ channel }) => {
          void bootstrapState.invalidate();
          openRoute(buildChannelSubPath(channel.id));
        },
        (err: unknown) => {
          setSidebarError(
            err instanceof Error ? err.message : "Failed to open group DM",
          );
        },
      );
  };

  const activeChannelId = route.kind === "channel" ? route.channelId : null;

  return (
    <div
      data-testid="team-chat-sidebar"
      className="flex flex-col gap-3 px-2 py-1 text-sm"
    >
      {sidebarError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
        >
          <span className="min-w-0 flex-1 truncate">{sidebarError}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setSidebarError(null)}
            className="shrink-0 rounded p-0.5 hover:bg-destructive/15"
          >
            <Icon name="X" className="size-3" />
          </button>
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => openRoute("threads")}
        className={`flex items-center justify-between rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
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
          <span className="rounded-full bg-destructive px-1.5 py-0.5 text-[10px] font-semibold leading-none text-destructive-foreground">
            {bootstrap!.totalThreadUnreadCount}
          </span>
        ) : null}
      </button>

      {bootstrap?.currentUserRole === "owner" ? (
        <button
          type="button"
          onClick={() => openRoute("import")}
          className={`flex items-center justify-between rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
            route.kind === "import"
              ? "bg-state-active font-medium text-foreground"
              : "text-muted-foreground hover:bg-state-hover hover:text-foreground"
          }`}
        >
          <span className="flex items-center gap-2">
            <Icon name="ExternalLink" className="size-4 shrink-0" />
            <span>Import from Slack</span>
          </span>
          {bootstrap.slackImportStatus === "running" ? (
            <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-primary">
              Running
            </span>
          ) : null}
        </button>
      ) : null}

      <div>
        <div className="mb-1 flex items-center justify-between px-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Channels
          </span>
          <button
            type="button"
            aria-label="Create channel"
            onClick={() => setCreateOpen(true)}
            className="rounded p-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="Plus" className="size-3.5" />
          </button>
        </div>
        <div className="space-y-0.5">
          {regularChannels.map((channel) => {
            const active = activeChannelId === channel.id;
            const hasUnread = channel.unreadCount > 0 && !channel.muted;

            return (
              <div key={channel.id} className="group flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    handleSelectChannel(channel.id, channel.isMember);
                  }}
                  className={`flex min-w-0 flex-1 items-center justify-between rounded-md px-2 py-1 text-left transition-colors ${
                    active
                      ? "bg-state-active text-foreground"
                      : hasUnread
                        ? "font-semibold text-foreground hover:bg-state-hover"
                        : "text-muted-foreground hover:bg-state-hover hover:text-foreground"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {channel.kind === "private" ? (
                      <Icon name="Lock" className="size-3.5 shrink-0" />
                    ) : (
                      <span className="w-3.5 shrink-0 text-center font-mono text-xs">
                        #
                      </span>
                    )}
                    <span className="truncate">
                      {channelDisplayName(channel, profilesById, currentUserId)}
                    </span>
                    {!channel.isMember ? (
                      <span className="text-[10px] text-muted-foreground">
                        (join)
                      </span>
                    ) : null}
                  </span>
                  {channel.mentionUnreadCount > 0 && !channel.muted ? (
                    <span className="ml-1 shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-[10px] font-semibold leading-none text-destructive-foreground">
                      {channel.mentionUnreadCount}
                    </span>
                  ) : hasUnread ? (
                    <span className="ml-1 size-1.5 shrink-0 rounded-full bg-foreground" />
                  ) : null}
                </button>
                {channel.isMember ? (
                  <button
                    type="button"
                    aria-label={
                      channel.muted
                        ? `Unmute ${channel.name}`
                        : `Mute ${channel.name}`
                    }
                    title={channel.muted ? "Unmute channel" : "Mute channel"}
                    onClick={() => {
                      const nextMuted = !channel.muted;
                      setSidebarError(null);

                      const tx = beginBootstrapOptimistic(rpc, (current) =>
                        recomputeBootstrapUnreadTotals({
                          ...current,
                          channels: current.channels.map((ch) =>
                            ch.id === channel.id
                              ? { ...ch, muted: nextMuted }
                              : ch,
                          ),
                        }),
                      );

                      void rpc
                        .call("channels.update", {
                          channelId: channel.id,
                          muted: nextMuted,
                        })
                        .then(
                          () => tx.commit(bootstrapState.invalidate),
                          (err: unknown) => {
                            tx.rollback();
                            setSidebarError(
                              err instanceof Error
                                ? err.message
                                : "Failed to update channel",
                            );
                          },
                        );
                    }}
                    className={`rounded p-1 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground ${
                      channel.muted
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100"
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
                    onClick={() => {
                      setSidebarError(null);

                      const tx = beginBootstrapOptimistic(rpc, (current) =>
                        recomputeBootstrapUnreadTotals({
                          ...current,
                          channels:
                            channel.kind === "private"
                              ? current.channels.filter(
                                  (ch) => ch.id !== channel.id,
                                )
                              : current.channels.map((ch) =>
                                  ch.id === channel.id
                                    ? {
                                        ...ch,
                                        isMember: false,
                                        memberUserIds: ch.memberUserIds.filter(
                                          (uid) =>
                                            uid !== current.currentUserId,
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
                          () => tx.commit(bootstrapState.invalidate),
                          (err: unknown) => {
                            tx.rollback();
                            setSidebarError(
                              err instanceof Error
                                ? err.message
                                : "Failed to leave channel",
                            );
                          },
                        );
                    }}
                    className="rounded p-1 text-xs text-muted-foreground opacity-0 hover:bg-state-hover hover:text-foreground group-hover:opacity-100"
                  >
                    <Icon name="X" className="size-3" />
                  </button>
                ) : null}
              </div>
            );
          })}
          {archivedChannels.length > 0 ? (
            <details className="pt-1.5">
              <summary className="cursor-pointer select-none px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">
                Archived ({archivedChannels.length})
              </summary>
              <div className="mt-0.5 space-y-0.5">
                {archivedChannels.map((channel) => {
                  const active = activeChannelId === channel.id;

                  return (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => openRoute(buildChannelSubPath(channel.id))}
                      className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors ${
                        active
                          ? "bg-state-active text-foreground"
                          : "text-muted-foreground/80 hover:bg-state-hover hover:text-foreground"
                      }`}
                    >
                      <Icon
                        name="Archive"
                        className="size-3 shrink-0 opacity-70"
                      />
                      <span className="truncate">
                        {channelDisplayName(
                          channel,
                          profilesById,
                          currentUserId,
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </details>
          ) : null}
        </div>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between px-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Direct messages
          </span>
          <button
            type="button"
            aria-label="New direct message"
            onClick={() => setDmOpen(true)}
            className="rounded p-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="Plus" className="size-3.5" />
          </button>
        </div>
        <div className="space-y-0.5">
          {dmChannels.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              Start a 1:1 conversation
            </p>
          ) : (
            dmChannels.map((channel) => {
              const active = activeChannelId === channel.id;

              const isGroup = channel.isGroupDm === true;

              const isOnline =
                !isGroup &&
                channel.dmPeerUserId !== null &&
                onlineSet.has(channel.dmPeerUserId);

              const hasUnread = channel.unreadCount > 0 && !channel.muted;

              return (
                <button
                  key={channel.id}
                  type="button"
                  onClick={() => openRoute(buildChannelSubPath(channel.id))}
                  className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left transition-colors ${
                    active
                      ? "bg-state-active text-foreground"
                      : hasUnread
                        ? "font-semibold text-foreground hover:bg-state-hover"
                        : "text-muted-foreground hover:bg-state-hover hover:text-foreground"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {isGroup ? (
                      <Icon
                        name="Users"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    ) : (
                      <span
                        aria-label={isOnline ? "Online" : "Offline"}
                        className={`size-2 shrink-0 rounded-full ${
                          isOnline
                            ? "bg-success"
                            : "border border-muted-foreground/50"
                        }`}
                      />
                    )}
                    <span className="truncate">
                      {channelDisplayName(channel, profilesById, currentUserId)}
                    </span>
                  </span>
                  {hasUnread ? (
                    <span className="ml-1 shrink-0 rounded-full bg-destructive px-1.5 py-0.5 text-[10px] font-semibold leading-none text-destructive-foreground">
                      {channel.unreadCount}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create channel</DialogTitle>
          </DialogHeader>
          <form
            id="team-chat-create-channel"
            onSubmit={handleCreateChannel}
            className="space-y-3"
          >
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
            {newKind === "private" && teammates.length > 0 ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">
                  Members
                </span>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border p-2">
                  {teammates.map((member) => {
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
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start a direct message</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            {teammates.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No teammates joined yet. Invite teammates in Settings → Team.
              </p>
            ) : (
              teammates.map((member) => {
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
          {selectedGroupDmMembers.length >= 2 ? (
            <DialogFooter>
              <Button type="button" onClick={handleOpenGroupDm}>
                Start group DM ({selectedGroupDmMembers.length + 1})
              </Button>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>

      {teamMe &&
      teamMe.role === "member" &&
      !teamMe.hasExecutionHost &&
      !dismissedMachineCard ? (
        <div
          data-testid="team-chat-add-computer-card"
          className="rounded-lg border border-border bg-card p-3 text-xs"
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
}
