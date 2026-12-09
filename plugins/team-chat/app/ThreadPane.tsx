import type { TeamChatRole } from "../contract-shared";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  experimental_Icon as Icon,
  experimental_ResponsiveDrawerShell as ResponsiveDrawerShell,
  experimental_useViewStateSlot,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { teamChatRpcContract } from "../contract";
import type {
  AttachmentSummary,
  ChannelSummary,
  CustomEmojiSummary,
  TeamProfile,
  UserGroupSummary,
} from "../contract-shared";
import { MessageRow } from "./ChannelTimeline";
import { COMPOSER_DOCK_FADE_CLASS } from "./depth";
import { LightboxImage } from "./LightboxImage";
import { MessageComposer } from "./MessageComposer";
import {
  getChatStore,
  subscribeChatRealtimeEvent,
  useThreadData,
} from "./state";
import {
  THREAD_POSITION_SLOT,
  isThreadPosition,
  positionForEntryChange,
  restoredThreadScrollTop,
  threadPosition,
  type ThreadPosition,
} from "./timeline-position";
import { channelDisplayName } from "./types";

interface ThreadPaneProps {
  rootMessageId: string;
  compact: boolean;
  profiles: readonly TeamProfile[];
  profilesById: ReadonlyMap<string, TeamProfile>;
  mentionHandles?: ReadonlySet<string>;
  channels: readonly ChannelSummary[];
  currentUserId: string;
  currentUserRole: TeamChatRole;
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
  userGroupHandles?: ReadonlySet<string>;
  userGroups?: readonly UserGroupSummary[];
  highlightMessageId?: string | null;
  onClose: () => void;
  onCopyLink: (messageId: string, rootMessageId?: string) => void;
  onTogglePin?: (messageId: string, pinned: boolean) => void;
}

export const ThreadPane = memo(function ThreadPane({
  rootMessageId,
  compact,
  profiles,
  profilesById,
  mentionHandles,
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
  const store = getChatStore(rpc);
  const threadState = useThreadData(rpc, rootMessageId);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [showThreadSkeleton, setShowThreadSkeleton] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const prevReplyCountRef = useRef(0);
  const countedRootRef = useRef(rootMessageId);

  const positionSlot = experimental_useViewStateSlot(
    THREAD_POSITION_SLOT,
    isThreadPosition,
  );

  const positionRef = useRef<ThreadPosition | null>(null);
  const pendingPositionRef = useRef<ThreadPosition | null>(null);
  /** True until the pane is shown, and again once it is hidden or removed. */
  const awayRef = useRef(true);

  // INVARIANT: this runs before the replies effect below, which applies the position it reads.
  useLayoutEffect(() => {
    const arriving = awayRef.current;
    awayRef.current = false;

    if (arriving) {
      pendingPositionRef.current = positionSlot.read();
    } else {
      // INVARIANT: here the pane stayed on screen while the history entry changed under it.
      const shownRootId = countedRootRef.current;

      const { apply, pending } = positionForEntryChange(
        positionSlot,
        (position) => position.rootMessageId === shownRootId,
      );

      const el = scrollContainerRef.current;
      pendingPositionRef.current = pending;

      if (apply && el && !highlightMessageId) {
        el.scrollTop = restoredThreadScrollTop(el, apply);
        positionRef.current = threadPosition(el, apply.rootMessageId);
      }
    }

    return () => {
      if (positionRef.current) positionSlot.write(positionRef.current);
    };
    // oxlint-disable-next-line react/exhaustive-deps
  }, [positionSlot]);

  useLayoutEffect(
    () => () => {
      awayRef.current = true;
    },
    [],
  );

  const [lightboxImage, setLightboxImage] = useState<AttachmentSummary | null>(
    null,
  );

  useEffect(() => {
    setThreadError(null);
    void store.loadThread(rpc, rootMessageId);
  }, [rootMessageId, rpc, store]);

  useEffect(() => {
    const waiting =
      threadState.loading &&
      (!threadState.rootMessage ||
        (threadState.replies.length === 0 && !threadState.loaded));

    if (!waiting) {
      setShowThreadSkeleton(false);

      return;
    }

    const timer = window.setTimeout(() => {
      setShowThreadSkeleton(true);
    }, 120);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    threadState.loaded,
    threadState.loading,
    threadState.replies.length,
    threadState.rootMessage,
  ]);

  useEffect(
    () =>
      subscribeChatRealtimeEvent((event) => {
        if (event.type === "read.updated" || event.__handledByStore) {
          return;
        }

        if (
          event.type === "reconcile" ||
          event.messageId === rootMessageId ||
          event.parentMessageId === rootMessageId
        ) {
          void store.loadThread(rpc, rootMessageId, {
            silent: true,
            force: true,
          });
        }
      }),
    [rootMessageId, rpc, store],
  );

  const handleToggleReaction = useCallback(
    (messageId: string, emoji: string) => {
      setThreadError(null);
      store.toggleReaction(rpc, {
        channelId: threadState.channelId || undefined,
        rootMessageId,
        messageId,
        emoji,
        currentUserId,
        onError: setThreadError,
      });
    },
    [currentUserId, rootMessageId, rpc, store, threadState.channelId],
  );

  const handleEditMessage = useCallback(
    async (messageId: string, body: string) => {
      setThreadError(null);
      await store.editMessage(rpc, {
        channelId: threadState.channelId || undefined,
        rootMessageId,
        messageId,
        body,
      });
    },
    [rootMessageId, rpc, store, threadState.channelId],
  );

  const handleDeleteMessage = useCallback(
    async (messageId: string) => {
      setThreadError(null);
      await store.deleteMessage(rpc, {
        channelId: threadState.channelId || undefined,
        rootMessageId,
        messageId,
      });
    },
    [rootMessageId, rpc, store, threadState.channelId],
  );

  const handleSendReply = useCallback(
    async ({
      body,
      attachmentIds,
      attachments = [],
      resolveAttachments,
      broadcastToChannel,
    }: {
      body: string;
      attachmentIds: string[];
      attachments?: AttachmentSummary[];
      resolveAttachments?: () => Promise<AttachmentSummary[]>;
      broadcastToChannel?: boolean;
    }) => {
      if (!threadState.channelId) return;
      setThreadError(null);
      await store.sendThreadReply(rpc, {
        rootMessageId,
        channelId: threadState.channelId,
        body,
        attachmentIds,
        attachments,
        resolveAttachments,
        broadcastToChannel,
        currentUserId,
      });
    },
    [currentUserId, rootMessageId, rpc, store, threadState.channelId],
  );

  const rootMessage = threadState.rootMessage;
  const replies = threadState.replies;

  useLayoutEffect(() => {
    const el = scrollContainerRef.current;

    if (!el) return;

    if (countedRootRef.current !== rootMessageId) {
      countedRootRef.current = rootMessageId;
      prevReplyCountRef.current = 0;
    }

    const pending = pendingPositionRef.current;

    if (pending && threadState.loaded) {
      pendingPositionRef.current = null;

      if (pending.rootMessageId === rootMessageId && !highlightMessageId) {
        el.scrollTop = restoredThreadScrollTop(el, pending);
        prevReplyCountRef.current = replies.length;
      }
    }

    if (replies.length > prevReplyCountRef.current) {
      el.scrollTop = el.scrollHeight;
    }

    prevReplyCountRef.current = replies.length;
    positionRef.current = threadPosition(el, rootMessageId);
  }, [highlightMessageId, replies.length, rootMessageId, threadState.loaded]);
  const channelId = threadState.channelId;
  const activeChannel = channels.find((channel) => channel.id === channelId);

  const headerChannelLabel = activeChannel
    ? `${activeChannel.kind === "dm" ? "" : "#"}${channelDisplayName(activeChannel, profilesById, currentUserId)}`
    : threadState.channelKind === "dm"
      ? "Direct message"
      : `#${threadState.channelName}`;

  const displayError = threadError ?? threadState.error;

  const inner = (
    <div
      data-testid="team-chat-thread-pane"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-hairline px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <p className="text-sm font-semibold text-foreground">Thread</p>
          <span className="max-w-44 truncate rounded-md bg-surface-recessed px-1.5 py-0.5 text-caption text-muted-foreground">
            {headerChannelLabel}
          </span>
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="Close thread"
          onClick={onClose}
        >
          <Icon name="X" className="size-4" />
        </Button>
      </div>

      <div
        ref={scrollContainerRef}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
        onScroll={(event) => {
          positionRef.current = threadPosition(
            event.currentTarget,
            rootMessageId,
          );
        }}
      >
        {displayError ? (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-surface-destructive-border bg-surface-destructive px-2.5 py-1.5 text-xs text-destructive-text"
          >
            <span>{displayError}</span>
            {threadState.error && !threadError ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void store.loadThread(rpc, rootMessageId, { force: true })
                }
              >
                Retry
              </Button>
            ) : null}
            <button
              type="button"
              aria-label="Dismiss thread error"
              onClick={() => setThreadError(null)}
              className="rounded-md p-0.5 hover:bg-state-hover"
            >
              <Icon name="X" className="size-3" />
            </button>
          </div>
        ) : null}
        {threadState.loading && !rootMessage ? (
          showThreadSkeleton ? (
            <div className="space-y-3 py-2">
              <div className="h-14 animate-pulse rounded-lg bg-surface-recessed" />
              <div className="h-10 animate-pulse rounded-lg bg-surface-recessed" />
            </div>
          ) : null
        ) : rootMessage ? (
          <>
            <div className="rounded-xl bg-surface-recessed/70 p-1.5">
              <MessageRow
                message={rootMessage}
                grouped={false}
                profilesById={profilesById}
                mentionHandles={mentionHandles}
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

            {replies.length > 0 ? (
              <div className="my-3 flex items-center gap-2 text-caption font-medium text-muted-foreground">
                <div className="h-px flex-1 bg-border-hairline" />
                <span className="rounded-full bg-surface-recessed px-2.5 py-0.5">
                  {`${replies.length} ${replies.length === 1 ? "reply" : "replies"}`}
                </span>
                <div className="h-px flex-1 bg-border-hairline" />
              </div>
            ) : threadState.loading && showThreadSkeleton ? (
              <div className="mt-3 space-y-2">
                <div className="h-10 animate-pulse rounded-lg bg-surface-recessed" />
                <div className="h-10 animate-pulse rounded-lg bg-surface-recessed" />
              </div>
            ) : threadState.loaded ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No replies yet. Add the first reply below.
              </p>
            ) : null}

            <div className="space-y-1.5">
              {replies.map((reply) => (
                <MessageRow
                  key={reply.id}
                  message={reply}
                  grouped={false}
                  profilesById={profilesById}
                  mentionHandles={mentionHandles}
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
        <div className={`shrink-0 p-3 pt-1 ${COMPOSER_DOCK_FADE_CLASS}`}>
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
        <DialogContent className="max-w-4xl p-4 duration-(--motion-duration-fast)">
          <DialogTitle className="truncate text-sm font-medium">
            {lightboxImage?.fileName ?? "Image preview"}
          </DialogTitle>
          {lightboxImage ? (
            <LightboxImage key={lightboxImage.id} attachment={lightboxImage} />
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
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-border-seam bg-background">
      {inner}
    </aside>
  );
});
