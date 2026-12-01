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
  type MessageSummary,
  type TeamProfile,
} from "../contract";
import { MessageRow } from "./ChannelTimeline";
import { MessageComposer } from "./MessageComposer";
import { subscribeChatRealtimeEvent, useTeamChatBootstrap } from "./state";
import { channelDisplayName } from "./types";

interface ThreadPaneProps {
  rootMessageId: string;
  compact: boolean;
  profiles: readonly TeamProfile[];
  profilesById: ReadonlyMap<string, TeamProfile>;
  channels: readonly ChannelSummary[];
  currentUserId: string;
  currentUserRole: "owner" | "member";
  highlightMessageId?: string | null;
  onClose: () => void;
  onCopyLink: (messageId: string, rootMessageId?: string) => void;
}

export function ThreadPane({
  rootMessageId,
  compact,
  profiles,
  profilesById,
  channels,
  currentUserId,
  currentUserRole,
  highlightMessageId = null,
  onClose,
  onCopyLink,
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

  const [lightboxImage, setLightboxImage] = useState<AttachmentSummary | null>(
    null,
  );

  const invalidateBootstrapRef = useRef(bootstrapState.invalidate);
  invalidateBootstrapRef.current = bootstrapState.invalidate;
  const activeRootRef = useRef(rootMessageId);
  activeRootRef.current = rootMessageId;
  const loadingInFlightRef = useRef(false);
  const reloadQueuedRef = useRef(false);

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

        setRootMessage(res.rootMessage);
        setReplies(res.replies);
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
                highlighted={highlightMessageId === rootMessage.id}
                hideThreadSummary
                onToggleReaction={(messageId, emoji) => {
                  void rpc
                    .call("reactions.toggle", { messageId, emoji })
                    .then(() => loadThread({ silent: true }));
                }}
                onEditMessage={async (messageId, body) => {
                  await rpc.call("messages.edit", { messageId, body });
                  await loadThread({ silent: true });
                }}
                onDeleteMessage={async (messageId) => {
                  await rpc.call("messages.delete", { messageId });
                  await loadThread({ silent: true });
                }}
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
                  highlighted={highlightMessageId === reply.id}
                  hideThreadSummary
                  onToggleReaction={(messageId, emoji) => {
                    void rpc
                      .call("reactions.toggle", { messageId, emoji })
                      .then(() => loadThread({ silent: true }));
                  }}
                  onEditMessage={async (messageId, body) => {
                    await rpc.call("messages.edit", { messageId, body });
                    await loadThread({ silent: true });
                  }}
                  onDeleteMessage={async (messageId) => {
                    await rpc.call("messages.delete", { messageId });
                    await loadThread({ silent: true });
                  }}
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
            showAlsoSendToChannel
            onSend={async ({ body, attachmentIds, broadcastToChannel }) => {
              await rpc.call("messages.send", {
                channelId,
                body,
                parentMessageId: rootMessage.id,
                broadcastToChannel,
                attachmentIds,
              });
              await loadThread({ silent: true });
            }}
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
