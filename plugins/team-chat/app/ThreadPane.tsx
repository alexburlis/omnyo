import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_ResponsiveDrawerShell as ResponsiveDrawerShell,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  teamChatRpcContract,
  type AttachmentSummary,
  type ChannelSummary,
  type CustomEmojiSummary,
  type MessageSummary,
  type TeamProfile,
  type UserGroupSummary,
} from "../contract";
import { MessageRow } from "./ChannelTimeline";
import { MessageComposer } from "./MessageComposer";
import {
  applyMessageDeleteOptimistic,
  applyMessageEditOptimistic,
  applyMessageReactionOptimistic,
  subscribeChatRealtimeEvent,
  useTeamChatBootstrap,
} from "./state";
import { channelDisplayName } from "./types";

interface ThreadPaneProps {
  rootMessageId: string;
  compact: boolean;
  profiles: readonly TeamProfile[];
  profilesById: ReadonlyMap<string, TeamProfile>;
  channels: readonly ChannelSummary[];
  currentUserId: string;
  currentUserRole: "owner" | "member";
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
  userGroupHandles?: ReadonlySet<string>;
  userGroups?: readonly UserGroupSummary[];
  highlightMessageId?: string | null;
  onClose: () => void;
  onCopyLink: (messageId: string, rootMessageId?: string) => void;
  onTogglePin?: (messageId: string, pinned: boolean) => void;
}

export function ThreadPane({
  rootMessageId,
  compact,
  profiles,
  profilesById,
  channels,
  currentUserId,
  currentUserRole,
  customEmojisByName,
  userGroupHandles,
  userGroups,
  highlightMessageId = null,
  onClose,
  onCopyLink,
  onTogglePin,
}: ThreadPaneProps) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const bootstrapState = useTeamChatBootstrap();
  const [rootMessage, setRootMessage] = useState<MessageSummary | null>(null);
  const [replies, setReplies] = useState<MessageSummary[]>([]);
  const [channelId, setChannelId] = useState<string>("");
  const [channelName, setChannelName] = useState<string>("Thread");

  const [channelKind, setChannelKind] = useState<"public" | "private" | "dm">(
    "public",
  );

  const [loading, setLoading] = useState(true);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [lightboxImage, setLightboxImage] = useState<AttachmentSummary | null>(
    null,
  );

  const invalidateBootstrapRef = useRef(bootstrapState.invalidate);
  invalidateBootstrapRef.current = bootstrapState.invalidate;
  const activeRootRef = useRef(rootMessageId);
  activeRootRef.current = rootMessageId;
  const loadingInFlightRef = useRef(false);
  const reloadQueuedRef = useRef(false);
  const mutationGenRef = useRef(0);
  const inFlightMutationsRef = useRef(0);
  const latestGenByMessageRef = useRef(new Map<string, number>());

  const loadThreadRef = useRef<
    (options?: { silent?: boolean }) => Promise<void>
  >(async () => {});

  const loadThread = useCallback(
    async (options?: { silent?: boolean }) => {
      if (loadingInFlightRef.current) {
        reloadQueuedRef.current = true;

        return;
      }

      const requestedRootId = rootMessageId;
      const startedGen = mutationGenRef.current;
      loadingInFlightRef.current = true;

      if (!options?.silent) {
        setLoading(true);
      }

      try {
        const res = await rpc.call("messages.getThread", {
          rootMessageId: requestedRootId,
        });

        if (activeRootRef.current !== requestedRootId) {
          return;
        }

        if (
          inFlightMutationsRef.current === 0 &&
          mutationGenRef.current === startedGen
        ) {
          setRootMessage(res.rootMessage);
          setReplies(res.replies);
        }

        setChannelId(res.channelId);
        setChannelName(res.channelName);
        setChannelKind(res.channelKind);

        if (!options?.silent) {
          invalidateBootstrapRef.current();
        }
      } finally {
        loadingInFlightRef.current = false;

        if (activeRootRef.current === requestedRootId) {
          setLoading(false);
        }

        if (reloadQueuedRef.current) {
          reloadQueuedRef.current = false;
          void loadThreadRef.current({ silent: true });
        }
      }
    },
    [rootMessageId, rpc],
  );

  loadThreadRef.current = loadThread;

  useEffect(() => {
    reloadQueuedRef.current = false;
    setThreadError(null);
    void loadThread();
  }, [loadThread]);

  useEffect(
    () =>
      subscribeChatRealtimeEvent((event) => {
        if (event.type === "read.updated") {
          return;
        }

        if (
          event.type === "reconcile" ||
          event.messageId === rootMessageId ||
          event.parentMessageId === rootMessageId
        ) {
          void loadThread({ silent: true });
        }
      }),
    [loadThread, rootMessageId],
  );

  const patchMessage = (
    messageId: string,
    updater: (msg: MessageSummary) => MessageSummary,
  ) => {
    setRootMessage((prev) =>
      prev && prev.id === messageId ? updater(prev) : prev,
    );
    setReplies((prev) =>
      prev.map((entry) => (entry.id === messageId ? updater(entry) : entry)),
    );
  };

  const findMessage = (messageId: string): MessageSummary | undefined => {
    if (rootMessage?.id === messageId) return rootMessage;

    return replies.find((entry) => entry.id === messageId);
  };

  const handleToggleReaction = (messageId: string, emoji: string) => {
    const previous = findMessage(messageId);

    if (!previous) return;
    const gen = (mutationGenRef.current += 1);
    latestGenByMessageRef.current.set(messageId, gen);
    inFlightMutationsRef.current += 1;
    setThreadError(null);

    patchMessage(messageId, (msg) =>
      applyMessageReactionOptimistic(msg, emoji, currentUserId),
    );

    void rpc
      .call("reactions.toggle", { messageId, emoji })
      .then(
        (res) => {
          if (latestGenByMessageRef.current.get(messageId) === gen) {
            patchMessage(messageId, (msg) => ({
              ...msg,
              reactions: res.reactions,
            }));
          }
        },
        (err: unknown) => {
          if (latestGenByMessageRef.current.get(messageId) === gen) {
            patchMessage(messageId, () => previous);
          }

          setThreadError(
            err instanceof Error ? err.message : "Could not update reaction",
          );
        },
      )
      .finally(() => {
        inFlightMutationsRef.current = Math.max(
          0,
          inFlightMutationsRef.current - 1,
        );
      });
  };

  const handleEditMessage = async (messageId: string, body: string) => {
    const previous = findMessage(messageId);

    if (!previous) return;
    const gen = (mutationGenRef.current += 1);
    latestGenByMessageRef.current.set(messageId, gen);
    inFlightMutationsRef.current += 1;
    setThreadError(null);

    patchMessage(messageId, (msg) =>
      applyMessageEditOptimistic(msg, body, Date.now()),
    );

    try {
      const res = await rpc.call("messages.edit", { messageId, body });

      if (latestGenByMessageRef.current.get(messageId) === gen) {
        patchMessage(messageId, () => res.message);
      }
    } catch (err) {
      if (latestGenByMessageRef.current.get(messageId) === gen) {
        patchMessage(messageId, () => previous);
      }

      throw err;
    } finally {
      inFlightMutationsRef.current = Math.max(
        0,
        inFlightMutationsRef.current - 1,
      );
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    const previous = findMessage(messageId);

    if (!previous) return;
    const gen = (mutationGenRef.current += 1);
    latestGenByMessageRef.current.set(messageId, gen);
    inFlightMutationsRef.current += 1;
    setThreadError(null);

    patchMessage(messageId, (msg) =>
      applyMessageDeleteOptimistic(msg, Date.now()),
    );

    try {
      const res = await rpc.call("messages.delete", { messageId });

      if (latestGenByMessageRef.current.get(messageId) === gen) {
        patchMessage(messageId, () => res.message);
      }
    } catch (err) {
      if (latestGenByMessageRef.current.get(messageId) === gen) {
        patchMessage(messageId, () => previous);
      }

      throw err;
    } finally {
      inFlightMutationsRef.current = Math.max(
        0,
        inFlightMutationsRef.current - 1,
      );
    }
  };

  const handleSendReply = async ({
    body,
    attachmentIds,
    attachments = [],
    broadcastToChannel,
  }: {
    body: string;
    attachmentIds: string[];
    attachments?: AttachmentSummary[];
    broadcastToChannel?: boolean;
  }) => {
    if (!rootMessage) return;
    const gen = (mutationGenRef.current += 1);
    inFlightMutationsRef.current += 1;
    const tempId = `optimistic_reply_${gen}_${Date.now()}`;
    const now = Date.now();
    const prevRoot = rootMessage;

    const optimisticReply: MessageSummary = {
      id: tempId,
      channelId,
      seq: (replies.at(-1)?.seq ?? rootMessage.seq) + 1,
      parentMessageId: rootMessage.id,
      broadcastToChannel: Boolean(broadcastToChannel),
      authorUserId: currentUserId,
      body,
      createdAt: now,
      editedAt: null,
      deletedAt: null,
      reactions: [],
      attachments,
      replyCount: 0,
      latestReplyAt: null,
      replyParticipantUserIds: [],
      mentionUserIds: [],
      mentionsChannel: false,
    };

    setReplies((prev) => [...prev, optimisticReply]);
    setRootMessage((prev) =>
      prev
        ? {
            ...prev,
            replyCount: prev.replyCount + 1,
            latestReplyAt: now,
            replyParticipantUserIds: prev.replyParticipantUserIds.includes(
              currentUserId,
            )
              ? prev.replyParticipantUserIds
              : [...prev.replyParticipantUserIds, currentUserId],
          }
        : prev,
    );

    try {
      const { message } = await rpc.call("messages.send", {
        channelId,
        body,
        parentMessageId: rootMessage.id,
        broadcastToChannel,
        attachmentIds,
      });

      setReplies((prev) => {
        const hasReal = prev.some((entry) => entry.id === message.id);

        if (hasReal) {
          return prev.filter((entry) => entry.id !== tempId);
        }

        return prev.map((entry) => (entry.id === tempId ? message : entry));
      });
    } catch (err) {
      setReplies((prev) => prev.filter((entry) => entry.id !== tempId));
      setRootMessage((prev) =>
        prev
          ? {
              ...prev,
              replyCount: prevRoot.replyCount,
              latestReplyAt: prevRoot.latestReplyAt,
              replyParticipantUserIds: prevRoot.replyParticipantUserIds,
            }
          : prev,
      );
      throw err;
    } finally {
      inFlightMutationsRef.current = Math.max(
        0,
        inFlightMutationsRef.current - 1,
      );
    }
  };

  const activeChannel = channels.find((channel) => channel.id === channelId);

  const headerChannelLabel = activeChannel
    ? `${activeChannel.kind === "dm" ? "" : "#"}${channelDisplayName(activeChannel, profilesById)}`
    : channelKind === "dm"
      ? "Direct message"
      : `#${channelName}`;

  const inner = (
    <div
      data-testid="team-chat-thread-pane"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Thread</p>
          <p className="truncate text-xs text-muted-foreground">
            {headerChannelLabel}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label="Close thread"
          onClick={onClose}
        >
          <Icon name="X" className="size-4" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {threadError ? (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
          >
            <span>{threadError}</span>
            <button
              type="button"
              aria-label="Dismiss thread error"
              onClick={() => setThreadError(null)}
              className="rounded p-0.5 hover:bg-destructive/15"
            >
              <Icon name="X" className="size-3" />
            </button>
          </div>
        ) : null}
        {loading && !rootMessage ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            Loading thread…
          </p>
        ) : rootMessage ? (
          <>
            <div className="border-b border-border-hairline pb-3">
              <MessageRow
                message={rootMessage}
                grouped={false}
                profilesById={profilesById}
                currentUserId={currentUserId}
                currentUserRole={currentUserRole}
                customEmojisByName={customEmojisByName}
                userGroupHandles={userGroupHandles}
                highlighted={highlightMessageId === rootMessage.id}
                hideThreadSummary
                onToggleReaction={handleToggleReaction}
                onTogglePin={onTogglePin}
                onEditMessage={handleEditMessage}
                onDeleteMessage={handleDeleteMessage}
                onCopyLink={(id) => onCopyLink(id)}
                onOpenLightbox={setLightboxImage}
              />
            </div>

            <div className="mt-2 space-y-1">
              {replies.map((reply) => (
                <MessageRow
                  key={reply.id}
                  message={reply}
                  grouped={false}
                  profilesById={profilesById}
                  currentUserId={currentUserId}
                  currentUserRole={currentUserRole}
                  customEmojisByName={customEmojisByName}
                  userGroupHandles={userGroupHandles}
                  highlighted={highlightMessageId === reply.id}
                  hideThreadSummary
                  onToggleReaction={handleToggleReaction}
                  onTogglePin={onTogglePin}
                  onEditMessage={handleEditMessage}
                  onDeleteMessage={handleDeleteMessage}
                  onCopyLink={(id) => onCopyLink(id, rootMessage.id)}
                  onOpenLightbox={setLightboxImage}
                />
              ))}
            </div>
          </>
        ) : (
          <p className="py-6 text-center text-xs text-muted-foreground">
            Thread not found.
          </p>
        )}
      </div>

      {rootMessage && rootMessage.deletedAt === null && channelId ? (
        <div className="border-t border-border p-3">
          <MessageComposer
            channelId={channelId}
            rootMessageId={rootMessage.id}
            placeholder="Reply in thread…"
            profiles={profiles}
            channels={channels}
            userGroups={userGroups}
            showAlsoSendToChannel
            onSend={handleSendReply}
            onSendWithAttachments={handleSendReply}
          />
        </div>
      ) : null}
      <Dialog
        open={lightboxImage !== null}
        onOpenChange={(open) => {
          if (!open) setLightboxImage(null);
        }}
      >
        <DialogContent className="max-w-4xl p-4">
          <DialogTitle className="truncate text-sm font-medium">
            {lightboxImage?.fileName ?? "Image preview"}
          </DialogTitle>
          {lightboxImage ? (
            <div className="flex flex-col items-center gap-3">
              <img
                src={lightboxImage.downloadUrl}
                alt={lightboxImage.fileName}
                className="max-h-[75dvh] max-w-full rounded object-contain"
              />
              <a
                href={lightboxImage.downloadUrl}
                download={lightboxImage.fileName}
                className="text-xs font-medium text-muted-foreground underline hover:text-foreground"
              >
                Download {lightboxImage.fileName}
              </a>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );

  if (compact) {
    return (
      <ResponsiveDrawerShell
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        srLabel="Thread"
      >
        {inner}
      </ResponsiveDrawerShell>
    );
  }

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-border">
      {inner}
    </aside>
  );
}
