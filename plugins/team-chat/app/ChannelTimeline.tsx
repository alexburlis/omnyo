import { Fragment, useEffect, useRef, useState } from "react";
import { experimental_Icon as Icon, Markdown } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  QUICK_REACTION_EMOJIS,
  type AttachmentSummary,
  type CustomEmojiSummary,
  type MessageSummary,
  type TeamProfile,
} from "../contract";
import { COMMON_PICKER_EMOJIS } from "../server/slack/emoji-map";
import {
  prefetchTeamChatImage,
  teamChatImageSrcSet,
  teamChatImageThumbUrl,
} from "./image-urls";
import { LightboxImage } from "./LightboxImage";
import {
  formatBytes,
  formatClockTime,
  formatDayDivider,
  formatRelativeReply,
  isSameDay,
} from "./types";

interface ChannelTimelineProps {
  messages: readonly MessageSummary[];
  profilesById: ReadonlyMap<string, TeamProfile>;
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
  userGroupHandles?: ReadonlySet<string>;
  currentUserId: string;
  currentUserRole: "owner" | "member";
  lastReadSeq: number;
  highlightMessageId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onReplyThread: (rootMessageId: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onTogglePin?: (messageId: string, pinned: boolean) => void;
  onEditMessage: (messageId: string, body: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onCopyLink: (messageId: string) => void;
}

const FIVE_MIN_MS = 5 * 60 * 1000;

function ProfileAvatar({
  profile,
  size = "md",
}: {
  profile: TeamProfile | undefined;
  size?: "sm" | "md";
}) {
  const cls = size === "sm" ? "size-5 text-[10px]" : "size-8 text-xs";

  if (profile?.avatarUrl) {
    return (
      <img
        src={profile.avatarUrl}
        alt={profile.displayName}
        className={`${cls} shrink-0 rounded-md border border-border object-cover`}
      />
    );
  }

  const label = (profile?.displayName ?? "?").trim().slice(0, 1).toUpperCase();

  return (
    <span
      aria-hidden="true"
      className={`${cls} flex shrink-0 items-center justify-center rounded-md border border-border bg-surface-recessed font-semibold text-foreground`}
    >
      {label}
    </span>
  );
}

function highlightMentionsPlainText(
  segment: string,
  handles: ReadonlySet<string>,
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>,
): string {
  const withMentions = segment.replace(
    /(^|[\s(])@([a-zA-Z0-9._-]{1,48})/gu,
    (full, prefix: string, token: string) => {
      const lower = token.toLowerCase();

      if (
        lower === "channel" ||
        lower === "here" ||
        lower === "everyone" ||
        handles.has(lower)
      ) {
        return `${prefix}**\`@${token}\`**`;
      }

      return full;
    },
  );

  if (!customEmojisByName || customEmojisByName.size === 0) {
    return withMentions;
  }

  return withMentions.replace(
    /:([a-zA-Z0-9_+-]+):/gu,
    (full, name: string) => {
      const custom = customEmojisByName.get(name.toLowerCase());

      return custom ? `![:${custom.name}:](${custom.imageUrl})` : full;
    },
  );
}

function highlightMentionsForMarkdown(
  body: string,
  profilesById: ReadonlyMap<string, TeamProfile>,
  userGroupHandles?: ReadonlySet<string>,
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>,
): string {
  const handles = new Set<string>(
    [...profilesById.values()].map((p) => p.handle.toLowerCase()),
  );

  if (userGroupHandles) {
    for (const h of userGroupHandles) {
      handles.add(h.toLowerCase());
    }
  }

  return body
    .split(/(```[\s\S]*?```|`[^`\n]+`)/gu)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : highlightMentionsPlainText(part, handles, customEmojisByName),
    )
    .join("");
}

export function MessageRow({
  message,
  grouped,
  profilesById,
  customEmojisByName,
  userGroupHandles,
  currentUserId,
  currentUserRole,
  highlighted,
  onReplyThread,
  onToggleReaction,
  onTogglePin,
  onEditMessage,
  onDeleteMessage,
  onCopyLink,
  onOpenLightbox,
  hideThreadSummary = false,
}: {
  message: MessageSummary;
  grouped: boolean;
  profilesById: ReadonlyMap<string, TeamProfile>;
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
  userGroupHandles?: ReadonlySet<string>;
  currentUserId: string;
  currentUserRole: "owner" | "member";
  highlighted: boolean;
  onReplyThread?: (rootMessageId: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onTogglePin?: (messageId: string, pinned: boolean) => void;
  onEditMessage: (messageId: string, body: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onCopyLink: (messageId: string) => void;
  onOpenLightbox: (att: AttachmentSummary) => void;
  hideThreadSummary?: boolean;
}) {
  const author = profilesById.get(message.authorUserId);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.body);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [customEmojiOpen, setCustomEmojiOpen] = useState(false);
  const [customEmoji, setCustomEmoji] = useState("");

  const isDeleted = message.deletedAt !== null;
  const canEdit = !isDeleted && message.authorUserId === currentUserId;

  const canDelete =
    !isDeleted &&
    (message.authorUserId === currentUserId || currentUserRole === "owner");

  const images = message.attachments.filter((a) => a.isImage);
  const files = message.attachments.filter((a) => !a.isImage);

  return (
    <div
      id={`team-chat-msg-${message.id}`}
      data-testid={`message-row-${message.id}`}
      className={`group relative flex gap-3 rounded-lg px-2 py-1 transition-colors hover:bg-state-hover/50 ${
        highlighted ? "bg-surface-recessed ring-1 ring-foreground/40" : ""
      } ${grouped ? "pt-0.5" : "mt-2 pt-1.5"}`}
    >
      <div className="w-8 shrink-0">
        {grouped ? (
          <span className="hidden text-[10px] text-muted-foreground group-hover:inline">
            {formatClockTime(message.createdAt)}
          </span>
        ) : (
          <ProfileAvatar profile={author} />
        )}
      </div>

      <div className="min-w-0 flex-1 space-y-1">
        {grouped ? null : (
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-sm font-semibold text-foreground">
              {author?.displayName ?? message.authorUserId}
            </span>
            <span className="text-xs text-muted-foreground">
              @{author?.handle ?? message.authorUserId}
            </span>
            {author?.statusEmoji ? (
              <span
                title={author.statusText ?? undefined}
                className="text-xs"
              >
                {author.statusEmoji}
              </span>
            ) : null}
            {author?.title ? (
              <span className="text-[11px] text-muted-foreground">
                · {author.title}
              </span>
            ) : null}
            {author?.source === "slack_bot" ? (
              <span className="rounded border border-border px-1 py-0 text-[10px] font-medium text-muted-foreground">
                Bot
              </span>
            ) : author?.source === "slack_external" ? (
              <span className="rounded border border-border px-1 py-0 text-[10px] font-medium text-muted-foreground">
                External
              </span>
            ) : author?.source === "slack_import" ? (
              <span className="rounded border border-border px-1 py-0 text-[10px] font-medium text-muted-foreground">
                Imported
                {author.claimState === "public_only" &&
                author.claimedDisplayName
                  ? ` · ${author.claimedDisplayName} (unverified)`
                  : ""}
              </span>
            ) : author?.revokedAt ? (
              <span className="text-xs text-muted-foreground">
                (former member)
              </span>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {formatClockTime(message.createdAt)}
            </span>
            {message.editedAt ? (
              <span className="text-xs text-muted-foreground">(edited)</span>
            ) : null}
            {message.pinned ? (
              <span className="inline-flex items-center gap-0.5 rounded bg-surface-recessed px-1.5 py-0 text-[10px] font-medium text-muted-foreground">
                <Icon name="Pin" className="size-2.5" />
                Pinned
              </span>
            ) : null}
          </div>
        )}

        {!hideThreadSummary &&
        message.broadcastToChannel &&
        message.parentMessageId &&
        onReplyThread ? (
          <button
            type="button"
            onClick={() => onReplyThread(message.parentMessageId!)}
            className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            replied to a thread
          </button>
        ) : null}

        {isDeleted ? (
          <p className="text-sm italic text-muted-foreground">
            This message was deleted.
          </p>
        ) : editing ? (
          <div className="space-y-2 rounded-md border border-border bg-card p-2">
            <textarea
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              rows={2}
              className="w-full resize-none bg-transparent text-sm focus:outline-none"
            />
            <div className="flex justify-end gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditing(false);
                  setEditDraft(message.body);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={editDraft.trim().length === 0}
                onClick={() => {
                  const nextBody = editDraft.trim();
                  setActionError(null);
                  setEditing(false);
                  void onEditMessage(message.id, nextBody).catch((err) => {
                    setActionError(
                      err instanceof Error
                        ? err.message
                        : "Could not save message edit",
                    );
                  });
                }}
              >
                Save
              </Button>
            </div>
          </div>
        ) : (
          <div className="prose-sm max-w-none text-sm text-foreground">
            <Markdown
              content={highlightMentionsForMarkdown(
                message.body,
                profilesById,
                userGroupHandles,
                customEmojisByName,
              )}
            />
          </div>
        )}

        {actionError ? (
          <p className="text-xs text-destructive" role="alert">
            {actionError}
          </p>
        ) : null}

        {confirmingDelete ? (
          <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs">
            <span className="text-foreground">Delete this message?</span>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => {
                setActionError(null);
                setConfirmingDelete(false);
                void onDeleteMessage(message.id).catch((err) => {
                  setActionError(
                    err instanceof Error
                      ? err.message
                      : "Could not delete message",
                  );
                });
              }}
            >
              Delete
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setConfirmingDelete(false)}
            >
              Cancel
            </Button>
          </div>
        ) : null}

        {images.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {images.map((img) => {
              const thumbSrc = teamChatImageThumbUrl(
                img.downloadUrl,
                img.mime,
                640,
              );

              const thumbSrcSet = teamChatImageSrcSet(
                img.downloadUrl,
                img.mime,
              );

              return (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => onOpenLightbox(img)}
                  onMouseEnter={() => prefetchTeamChatImage(img.downloadUrl)}
                  onFocus={() => prefetchTeamChatImage(img.downloadUrl)}
                  className="overflow-hidden rounded-lg border border-border bg-surface-recessed transition-opacity hover:opacity-90"
                >
                  <img
                    src={thumbSrc}
                    srcSet={thumbSrcSet}
                    sizes="320px"
                    alt={img.fileName}
                    loading="lazy"
                    decoding="async"
                    className="max-h-60 max-w-xs object-contain"
                  />
                </button>
              );
            })}
          </div>
        ) : null}

        {files.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {files.map((file) => (
              <a
                key={file.id}
                href={file.downloadUrl}
                download={file.fileName}
                className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs hover:bg-state-hover"
              >
                <Icon
                  name="FileText"
                  className="size-4 text-muted-foreground"
                />
                <span className="max-w-52 truncate font-medium">
                  {file.fileName}
                </span>
                <span className="text-muted-foreground">
                  {formatBytes(file.sizeBytes)}
                </span>
              </a>
            ))}
          </div>
        ) : null}

        {message.reactions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {message.reactions.map((reaction) => {
              const customName =
                reaction.emoji.startsWith(":") && reaction.emoji.endsWith(":")
                  ? reaction.emoji.slice(1, -1).toLowerCase()
                  : null;

              const customEmojiObj = customName
                ? customEmojisByName?.get(customName)
                : undefined;

              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  onClick={() => onToggleReaction(message.id, reaction.emoji)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors ${
                    reaction.reactedByMe
                      ? "border-foreground/40 bg-state-active font-medium text-foreground"
                      : "border-border bg-card text-muted-foreground hover:bg-state-hover"
                  }`}
                >
                  {customEmojiObj ? (
                    <img
                      src={customEmojiObj.imageUrl}
                      alt={reaction.emoji}
                      className="size-3.5 object-contain"
                    />
                  ) : (
                    <span>{reaction.emoji}</span>
                  )}
                  <span>{reaction.count}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {!hideThreadSummary &&
        message.parentMessageId === null &&
        message.replyCount > 0 &&
        onReplyThread ? (
          <button
            type="button"
            onClick={() => onReplyThread(message.id)}
            className="mt-1 inline-flex items-center gap-2 rounded-md border border-border-hairline bg-card/60 px-2.5 py-1 text-xs hover:border-border hover:bg-state-hover"
          >
            <span className="flex -space-x-1">
              {message.replyParticipantUserIds.slice(0, 3).map((uid) => (
                <ProfileAvatar
                  key={uid}
                  profile={profilesById.get(uid)}
                  size="sm"
                />
              ))}
            </span>
            <span className="font-medium text-foreground">
              {message.replyCount}{" "}
              {message.replyCount === 1 ? "reply" : "replies"}
            </span>
            {message.latestReplyAt ? (
              <span className="text-muted-foreground">
                Last reply {formatRelativeReply(message.latestReplyAt)}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>

      {!isDeleted && !editing ? (
        <div className="absolute -top-3 right-2 flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5 opacity-100 shadow-sm transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
          {QUICK_REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={`React ${emoji}`}
              onClick={() => onToggleReaction(message.id, emoji)}
              className="rounded px-1.5 py-0.5 text-xs hover:bg-state-hover"
            >
              {emoji}
            </button>
          ))}
          <button
            type="button"
            aria-label="Pick emoji"
            onClick={() => setCustomEmojiOpen((open) => !open)}
            className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            +
          </button>
          {message.parentMessageId === null && onReplyThread ? (
            <button
              type="button"
              aria-label="Reply in thread"
              onClick={() => onReplyThread(message.id)}
              className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              Reply
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Copy link"
            onClick={() => onCopyLink(message.id)}
            className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            Link
          </button>
          {onTogglePin ? (
            <button
              type="button"
              aria-label={message.pinned ? "Unpin message" : "Pin message"}
              onClick={() => onTogglePin(message.id, !message.pinned)}
              className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              {message.pinned ? "Unpin" : "Pin"}
            </button>
          ) : null}
          {canEdit ? (
            <button
              type="button"
              aria-label="Edit message"
              onClick={() => {
                setEditDraft(message.body);
                setEditing(true);
              }}
              className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              Edit
            </button>
          ) : null}
          {canDelete ? (
            <button
              type="button"
              aria-label="Delete message"
              onClick={() => setConfirmingDelete(true)}
              className="rounded px-1.5 py-0.5 text-xs text-destructive hover:bg-destructive/10"
            >
              Delete
            </button>
          ) : null}
        </div>
      ) : null}

      {customEmojiOpen ? (
        <div className="absolute right-2 top-5 z-20 w-56 space-y-2 rounded-md border border-border bg-card p-2 shadow-md">
          <div className="grid grid-cols-8 gap-1">
            {COMMON_PICKER_EMOJIS.map((item) => (
              <button
                key={item.name}
                type="button"
                title={`:${item.name}:`}
                onClick={() => {
                  onToggleReaction(message.id, item.emoji);
                  setCustomEmojiOpen(false);
                }}
                className="rounded p-1 text-sm hover:bg-state-hover"
              >
                {item.emoji}
              </button>
            ))}
            {customEmojisByName
              ? [...customEmojisByName.values()].slice(0, 16).map((ce) => (
                  <button
                    key={ce.name}
                    type="button"
                    title={`:${ce.name}:`}
                    onClick={() => {
                      onToggleReaction(message.id, `:${ce.name}:`);
                      setCustomEmojiOpen(false);
                    }}
                    className="flex items-center justify-center rounded p-1 hover:bg-state-hover"
                  >
                    <img
                      src={ce.imageUrl}
                      alt={`:${ce.name}:`}
                      className="size-4 object-contain"
                    />
                  </button>
                ))
              : null}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();

              if (customEmoji.trim()) {
                onToggleReaction(message.id, customEmoji.trim());
                setCustomEmoji("");
                setCustomEmojiOpen(false);
              }
            }}
            className="flex items-center gap-1"
          >
            <input
              value={customEmoji}
              onChange={(e) => setCustomEmoji(e.target.value)}
              placeholder="Emoji"
              aria-label="Custom emoji"
              className="w-full rounded border border-border bg-transparent px-1.5 py-0.5 text-xs"
              autoFocus
            />
            <Button type="submit" size="sm">
              Add
            </Button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

export function ChannelTimeline({
  messages,
  profilesById,
  customEmojisByName,
  userGroupHandles,
  currentUserId,
  currentUserRole,
  lastReadSeq,
  highlightMessageId,
  hasMore,
  loadingMore,
  onLoadMore,
  onReplyThread,
  onToggleReaction,
  onTogglePin,
  onEditMessage,
  onDeleteMessage,
  onCopyLink,
}: ChannelTimelineProps) {
  const [lightboxImage, setLightboxImage] = useState<AttachmentSummary | null>(
    null,
  );

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevChannelIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!highlightMessageId) return;
    const el = document.getElementById(`team-chat-msg-${highlightMessageId}`);
    el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [highlightMessageId, messages.length]);

  useEffect(() => {
    if (highlightMessageId) return;
    const lastMsg = messages.at(-1);

    if (!lastMsg) {
      prevLastMsgIdRef.current = null;
      prevChannelIdRef.current = null;

      return;
    }

    const channelChanged = prevChannelIdRef.current !== lastMsg.channelId;
    const wasEmpty = prevLastMsgIdRef.current === null || channelChanged;
    const appended = prevLastMsgIdRef.current !== lastMsg.id;
    prevChannelIdRef.current = lastMsg.channelId;
    prevLastMsgIdRef.current = lastMsg.id;

    if (
      wasEmpty ||
      (appended &&
        (nearBottomRef.current || lastMsg.authorUserId === currentUserId))
    ) {
      const container = scrollContainerRef.current;

      if (container) {
        container.scrollTop = container.scrollHeight;
      }
    }
  }, [currentUserId, highlightMessageId, messages]);

  const firstUnreadId = messages.find(
    (m) => m.seq > lastReadSeq && m.authorUserId !== currentUserId,
  )?.id;

  return (
    <div
      ref={scrollContainerRef}
      onScroll={(event) => {
        const el = event.currentTarget;
        nearBottomRef.current =
          el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}
      className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
    >
      {hasMore ? (
        <div className="mb-3 flex justify-center">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? "Loading…" : "Load earlier messages"}
          </Button>
        </div>
      ) : null}

      {messages.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          No messages yet. Say hello to start the conversation.
        </div>
      ) : (
        messages.map((message, index) => {
          const previous = index > 0 ? messages[index - 1] : null;

          const showDayDivider =
            previous === null ||
            !isSameDay(previous.createdAt, message.createdAt);

          const showNewDivider = firstUnreadId === message.id;

          const grouped =
            !showDayDivider &&
            !showNewDivider &&
            previous !== null &&
            previous.deletedAt === null &&
            message.deletedAt === null &&
            previous.authorUserId === message.authorUserId &&
            message.createdAt - previous.createdAt <= FIVE_MIN_MS;

          return (
            <Fragment key={message.id}>
              {showDayDivider ? (
                <div className="my-3 flex items-center gap-3 text-[11px] font-medium text-muted-foreground">
                  <div className="h-px flex-1 bg-border-hairline" />
                  <span>{formatDayDivider(message.createdAt)}</span>
                  <div className="h-px flex-1 bg-border-hairline" />
                </div>
              ) : null}
              {showNewDivider ? (
                <div className="my-2 flex items-center gap-3 text-[11px] font-semibold text-destructive">
                  <div className="h-px flex-1 bg-destructive/40" />
                  <span>New messages</span>
                  <div className="h-px flex-1 bg-destructive/40" />
                </div>
              ) : null}
              <MessageRow
                message={message}
                grouped={grouped}
                profilesById={profilesById}
                customEmojisByName={customEmojisByName}
                userGroupHandles={userGroupHandles}
                currentUserId={currentUserId}
                currentUserRole={currentUserRole}
                highlighted={highlightMessageId === message.id}
                onReplyThread={onReplyThread}
                onToggleReaction={onToggleReaction}
                onTogglePin={onTogglePin}
                onEditMessage={onEditMessage}
                onDeleteMessage={onDeleteMessage}
                onCopyLink={onCopyLink}
                onOpenLightbox={setLightboxImage}
              />
            </Fragment>
          );
        })
      )}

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
            <LightboxImage key={lightboxImage.id} attachment={lightboxImage} />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
