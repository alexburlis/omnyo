import type { TeamChatRole } from "../contract-shared";
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useViewStateSlot,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { isContainerContextMenuTarget } from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  ResourceContextMenu,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import {
  QUICK_REACTION_EMOJIS,
  type AttachmentSummary,
  type CustomEmojiSummary,
  type MessageSummary,
  type TeamProfile,
} from "../contract-shared";
import { ChatMarkdown } from "./ChatMarkdown";
import { avatarTintStyle } from "./depth";
import {
  prefetchTeamChatImage,
  teamChatImageSrcSet,
  teamChatImageThumbUrl,
} from "./image-urls";
import { LightboxImage } from "./LightboxImage";
import {
  TIMELINE_POSITION_SLOT,
  isTimelinePosition,
  positionForEntryChange,
  restoredScrollTop,
  timelinePosition,
  type TimelinePosition,
} from "./timeline-position";
import { COMMON_PICKER_EMOJIS } from "./picker-emojis";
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
  mentionHandles?: ReadonlySet<string>;
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
  userGroupHandles?: ReadonlySet<string>;
  currentUserId: string;
  currentUserRole: TeamChatRole;
  channelName?: string;
  channelTopic?: string | null;
  isDm?: boolean;
  lastReadSeq: number;
  individuallyReadMessageIds?: readonly string[];
  highlightMessageId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onReplyThread: (rootMessageId: string) => void;
  onPrefetchThread?: (rootMessageId: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onTogglePin?: (messageId: string, pinned: boolean) => void;
  onEditMessage: (messageId: string, body: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onCopyLink: (messageId: string) => void;
}

const FIVE_MIN_MS = 5 * 60 * 1000;

const VIRTUALIZE_THRESHOLD = 120;

const ESTIMATED_ROW_HEIGHT = 84;

const OVERSCAN_ROWS = 15;

export const ProfileAvatar = memo(function ProfileAvatar({
  profile,
  size = "md",
  stacked = false,
}: {
  profile: TeamProfile | undefined;
  size?: "sm" | "md";
  stacked?: boolean;
}) {
  const cls =
    size === "sm" ? "size-5 rounded-md text-2xs" : "size-8 rounded-lg text-xs";

  if (profile?.avatarUrl) {
    return (
      <img
        src={profile.avatarUrl}
        alt={profile.displayName}
        className={`${cls} shrink-0 object-cover${stacked ? " ring-1 ring-surface-recessed-solid" : ""}`}
      />
    );
  }

  const label = (profile?.displayName ?? "?").trim().slice(0, 1).toUpperCase();

  const stackedRingClass = stacked ? " ring-1 ring-surface-recessed-solid" : "";

  if (profile) {
    return (
      <span
        aria-hidden="true"
        style={avatarTintStyle(profile.userId)}
        className={`${cls} flex shrink-0 items-center justify-center border font-semibold${stackedRingClass}`}
      >
        {label}
      </span>
    );
  }

  const fallbackSurfaceClass = stacked
    ? "border border-border-hairline bg-card"
    : "bg-surface-recessed";

  return (
    <span
      aria-hidden="true"
      className={`${cls} flex shrink-0 items-center justify-center ${fallbackSurfaceClass} font-semibold text-foreground${stackedRingClass}`}
    >
      {label}
    </span>
  );
});

export const MessageRow = memo(function MessageRow({
  message,
  grouped,
  profilesById,
  mentionHandles,
  customEmojisByName,
  userGroupHandles,
  currentUserId,
  currentUserRole,
  highlighted,
  onReplyThread,
  onPrefetchThread,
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
  mentionHandles?: ReadonlySet<string>;
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
  userGroupHandles?: ReadonlySet<string>;
  currentUserId: string;
  currentUserRole: TeamChatRole;
  highlighted: boolean;
  onReplyThread?: (rootMessageId: string) => void;
  onPrefetchThread?: (rootMessageId: string) => void;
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
  const [copiedLink, setCopiedLink] = useState(false);
  const [touchActionsOpen, setTouchActionsOpen] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const messageRowRef = useRef<HTMLDivElement | null>(null);
  const emojiPickerRef = useRef<HTMLDivElement | null>(null);

  const clearTouchHoldTimer = () => {
    if (touchHoldTimerRef.current !== null) {
      clearTimeout(touchHoldTimerRef.current);
      touchHoldTimerRef.current = null;
    }

    touchStartRef.current = null;
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }

      clearTouchHoldTimer();
    };
  }, []);

  useEffect(() => {
    if (!touchActionsOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setTouchActionsOpen(false);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (
        messageRowRef.current &&
        event.target instanceof Node &&
        !messageRowRef.current.contains(event.target)
      ) {
        setTouchActionsOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [touchActionsOpen]);

  useEffect(() => {
    if (!customEmojiOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCustomEmojiOpen(false);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (
        emojiPickerRef.current &&
        event.target instanceof Node &&
        !emojiPickerRef.current.contains(event.target)
      ) {
        setCustomEmojiOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [customEmojiOpen]);

  const resolvedMentionHandles = useMemo(() => {
    if (mentionHandles) return mentionHandles;
    const handles = new Set<string>();

    for (const p of profilesById.values()) {
      handles.add(p.handle.toLowerCase());
    }

    if (userGroupHandles) {
      for (const h of userGroupHandles) {
        handles.add(h.toLowerCase());
      }
    }

    return handles;
  }, [mentionHandles, profilesById, userGroupHandles]);

  const isDeleted = message.deletedAt !== null;
  const canEdit = !isDeleted && message.authorUserId === currentUserId;

  const canDelete =
    !isDeleted &&
    (message.authorUserId === currentUserId || currentUserRole === "owner");

  const images = useMemo(
    () => message.attachments.filter((a) => a.isImage),
    [message.attachments],
  );

  const files = useMemo(
    () => message.attachments.filter((a) => !a.isImage),
    [message.attachments],
  );

  const messageContextMenuItems: ResourceOverflowMenuItem[] = [
    ...(message.parentMessageId === null && onReplyThread
      ? [
          {
            label: "Reply in thread",
            icon: "MessageSquare" as const,
            onSelect: () => onReplyThread(message.id),
          },
        ]
      : []),
    ...(message.body.length > 0
      ? [
          {
            label: "Copy message",
            icon: "Copy" as const,
            onSelect: () => {
              void experimental_copyToClipboard({ text: message.body });
            },
          },
        ]
      : []),
    {
      label: "Copy link",
      icon: "Link2",
      onSelect: () => onCopyLink(message.id),
    },
    ...(onTogglePin
      ? [
          {
            label: message.pinned ? "Unpin message" : "Pin message",
            icon: (message.pinned ? "PinOff" : "Pin") as "PinOff" | "Pin",
            onSelect: () => onTogglePin(message.id, !message.pinned),
          },
        ]
      : []),
    ...(canEdit || canDelete ? [{ kind: "separator" as const }] : []),
    ...(canEdit
      ? [
          {
            label: "Edit message",
            icon: "Edit" as const,
            onSelect: () => {
              setEditDraft(message.body);
              setEditing(true);
            },
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            label: "Delete message",
            icon: "Trash2" as const,
            tone: "destructive" as const,
            onSelect: () => setConfirmingDelete(true),
          },
        ]
      : []),
  ];

  return (
    <ResourceContextMenu
      label={author?.displayName ?? "Message actions"}
      disabled={isDeleted || editing}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
      items={messageContextMenuItems}
    >
      <div
        ref={messageRowRef}
        id={`team-chat-msg-${message.id}`}
      data-testid={`message-row-${message.id}`}
      tabIndex={-1}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch" || isDeleted || editing) return;
        clearTouchHoldTimer();
        touchStartRef.current = { x: event.clientX, y: event.clientY };
        touchHoldTimerRef.current = setTimeout(() => {
          touchHoldTimerRef.current = null;
          touchStartRef.current = null;
          setTouchActionsOpen(true);
        }, 450);
      }}
      onPointerMove={(event) => {
        if (!touchStartRef.current) return;

        if (
          Math.hypot(
            event.clientX - touchStartRef.current.x,
            event.clientY - touchStartRef.current.y,
          ) > 8
        ) {
          clearTouchHoldTimer();
        }
      }}
      onPointerUp={clearTouchHoldTimer}
      onPointerCancel={clearTouchHoldTimer}
      style={
        !customEmojiOpen && !touchActionsOpen
          ? { contentVisibility: "auto", containIntrinsicSize: "auto 68px" }
          : undefined
      }
      className={`group relative flex gap-3 rounded-lg px-2 py-1 hover:bg-state-hover/50 focus:outline-none ${
        highlighted ? "bg-surface-selected" : ""
      } ${grouped ? "pt-0.5" : "mt-2 pt-1.5"}`}
    >
      <div className="flex w-10 shrink-0 justify-end pt-0.5">
        {grouped ? (
          <span
            title={new Date(message.createdAt).toLocaleString()}
            className="hidden whitespace-nowrap text-2xs leading-none text-muted-foreground tabular-nums group-hover:inline group-focus-within:inline"
          >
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
              {message.botHandle
                ? "Bot"
                : author?.displayName ?? message.authorUserId}
            </span>
            <span className="text-xs text-muted-foreground">
              @{message.botHandle ?? author?.handle ?? message.authorUserId}
            </span>
            {author?.statusEmoji ? (
              <span title={author.statusText ?? undefined} className="text-xs">
                {author.statusEmoji}
              </span>
            ) : null}
            {author?.title ? (
              <span className="text-caption text-muted-foreground">
                · {author.title}
              </span>
            ) : null}
            {author?.source === "slack_bot" ? (
              <span className="rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">
                Bot
              </span>
            ) : author?.source === "slack_external" ? (
              <span className="rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">
                External
              </span>
            ) : author?.source === "slack_import" ? (
              <span className="rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">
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
            <span
              title={new Date(message.createdAt).toLocaleString()}
              className="text-xs tabular-nums text-muted-foreground"
            >
              {formatClockTime(message.createdAt)}
            </span>
            {message.editedAt ? (
              <span className="text-xs text-muted-foreground">(edited)</span>
            ) : null}
            {message.pinned ? (
              <span className="inline-flex items-center gap-0.5 rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">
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
            onPointerDown={() => onPrefetchThread?.(message.parentMessageId!)}
            onClick={() => onReplyThread(message.parentMessageId!)}
            className="text-caption text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            replied to a thread
          </button>
        ) : null}

        {isDeleted ? (
          <p className="text-sm italic text-muted-foreground">
            This message was deleted.
          </p>
        ) : editing ? (
          <div className="space-y-2 rounded-xl border border-border bg-card p-2.5 shadow-card">
            <textarea
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setEditing(false);
                  setEditDraft(message.body);
                } else if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  editDraft.trim().length > 0
                ) {
                  e.preventDefault();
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
                }
              }}
              rows={2}
              autoFocus
              className="w-full resize-none bg-transparent text-sm focus:outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption text-muted-foreground">
                Enter to save · Esc to cancel
              </span>
              <div className="flex gap-1.5">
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
          </div>
        ) : (
          <div className="prose-sm max-w-none text-sm text-foreground">
            <ChatMarkdown
              content={message.body}
              mentionHandles={resolvedMentionHandles}
              customEmojisByName={customEmojisByName}
            />
          </div>
        )}

        {actionError ? (
          <p className="text-xs text-destructive-text" role="alert">
            {actionError}
          </p>
        ) : null}

        {confirmingDelete ? (
          <div className="flex items-center gap-2 rounded-lg border border-surface-destructive-border bg-surface-destructive px-2.5 py-1.5 text-xs">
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

        {!isDeleted && images.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {images.map((img) => {
              const isTinyBitmap =
                img.width !== null &&
                img.height !== null &&
                Math.max(img.width, img.height) <= 32;

              return (
                <ResourceContextMenu
                  key={img.id}
                  label={img.fileName}
                  items={[
                    {
                      label: "Preview image",
                      icon: "Eye",
                      onSelect: () => onOpenLightbox(img),
                    },
                    {
                      label: "Copy image URL",
                      icon: "Copy",
                      onSelect: () => {
                        void experimental_copyToClipboard({
                          text: img.downloadUrl,
                        });
                      },
                    },
                  ]}
                >
                  <button
                    type="button"
                    onClick={() => onOpenLightbox(img)}
                    onPointerEnter={() => prefetchTeamChatImage(img.downloadUrl)}
                    onPointerDown={() => prefetchTeamChatImage(img.downloadUrl)}
                    className="flex min-w-28 max-w-xs flex-col items-start gap-1.5 overflow-hidden rounded-lg bg-surface-recessed p-1.5 text-left transition-colors duration-(--motion-duration-fast) hover:bg-state-hover"
                  >
                    <div className="flex min-h-16 w-full items-center justify-center overflow-hidden rounded-md bg-background">
                      <img
                        src={teamChatImageThumbUrl(
                          img.downloadUrl,
                          img.mime,
                          640,
                        )}
                        srcSet={teamChatImageSrcSet(img.downloadUrl, img.mime)}
                        alt={img.fileName}
                        width={
                          img.width && img.width >= 96 ? img.width : undefined
                        }
                        height={
                          img.height && img.height >= 96 ? img.height : undefined
                        }
                        style={{
                          ...(img.width && img.height
                            ? { aspectRatio: `${img.width} / ${img.height}` }
                            : {}),
                          ...(isTinyBitmap
                            ? { imageRendering: "pixelated" }
                            : {}),
                        }}
                        loading="lazy"
                        decoding="async"
                        className="min-h-14 min-w-14 max-h-60 max-w-xs object-contain"
                      />
                    </div>
                    <span className="max-w-full truncate text-caption text-muted-foreground">
                      {img.fileName}
                      {img.sizeBytes > 0
                        ? ` · ${formatBytes(img.sizeBytes)}`
                        : ""}
                    </span>
                  </button>
                </ResourceContextMenu>
              );
            })}
          </div>
        ) : null}

        {!isDeleted && files.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {files.map((file) => (
              <a
                key={file.id}
                href={file.downloadUrl}
                download={file.fileName}
                className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-xs transition-colors duration-(--motion-duration-fast) hover:bg-state-hover"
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

        {!isDeleted && message.reactions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {message.reactions.map((reaction) => {
              const customName =
                reaction.emoji.startsWith(":") && reaction.emoji.endsWith(":")
                  ? reaction.emoji.slice(1, -1).toLowerCase()
                  : null;

              const customEmojiObj = customName
                ? customEmojisByName?.get(customName)
                : undefined;

              const reactorNames = reaction.userIds
                .slice(0, 6)
                .map((uid) => profilesById.get(uid)?.displayName ?? uid)
                .join(", ");

              const reactorTitle =
                reaction.count > 6
                  ? `${reactorNames}, +${reaction.count - 6} more`
                  : reactorNames;

              return (
                <button
                  key={reaction.emoji}
                  type="button"
                  title={reactorTitle || reaction.emoji}
                  onClick={() => onToggleReaction(message.id, reaction.emoji)}
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs transition-colors duration-(--motion-duration-fast) ${
                    reaction.reactedByMe
                      ? "border border-foreground/40 bg-surface-selected font-medium text-foreground"
                      : "bg-surface-recessed text-muted-foreground hover:bg-state-hover"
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
            onMouseEnter={() => onPrefetchThread?.(message.id)}
            onPointerDown={() => onPrefetchThread?.(message.id)}
            onClick={() => onReplyThread(message.id)}
            className="mt-1.5 inline-flex max-w-full min-w-0 items-center gap-2 rounded-lg bg-surface-recessed px-2.5 py-1 text-xs transition-colors duration-(--motion-duration-fast) hover:bg-state-hover"
          >
            <span className="flex shrink-0 -space-x-1">
              {message.replyParticipantUserIds.slice(0, 3).map((uid) => (
                <ProfileAvatar
                  key={uid}
                  profile={profilesById.get(uid)}
                  size="sm"
                  stacked
                />
              ))}
            </span>
            <span className="shrink-0 font-medium text-foreground">
              {`${message.replyCount} ${message.replyCount === 1 ? "reply" : "replies"}`}
            </span>
            {message.latestReplyAt ? (
              <span className="truncate text-muted-foreground">
                Last reply {formatRelativeReply(message.latestReplyAt)}
              </span>
            ) : null}
            <Icon
              name="ChevronRight"
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          </button>
        ) : null}
      </div>

      {!isDeleted && !editing ? (
        <button
          type="button"
          aria-label="Message actions"
          aria-expanded={touchActionsOpen}
          onClick={() => setTouchActionsOpen((open) => !open)}
          className={`hidden items-center justify-center self-start rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground [@media(hover:none)]:inline-flex pointer-coarse:inline-flex ${
            touchActionsOpen ? "bg-state-hover text-foreground" : ""
          }`}
        >
          <Icon name="MoreHorizontal" className="size-3.5" />
        </button>
      ) : null}

      {!isDeleted && !editing ? (
        <div
          className={`absolute -top-2 right-2 z-10 flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5 shadow-sm transition-opacity duration-(--motion-duration-fast) group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 ${
            touchActionsOpen
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none opacity-0"
          }`}
        >
          {QUICK_REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={`React ${emoji}`}
              onClick={() => {
                onToggleReaction(message.id, emoji);
                setTouchActionsOpen(false);
              }}
              className="rounded-md px-1.5 py-0.5 text-xs hover:bg-state-hover"
            >
              {emoji}
            </button>
          ))}
          <button
            type="button"
            aria-label="Pick emoji"
            title="Pick emoji"
            onClick={() => {
              setTouchActionsOpen(false);
              setCustomEmojiOpen((open) => !open);
            }}
            className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="Plus" className="size-3.5" />
          </button>
          <span
            className="mx-0.5 h-3.5 w-px bg-border-hairline"
            aria-hidden="true"
          />
          {message.parentMessageId === null && onReplyThread ? (
            <button
              type="button"
              aria-label="Reply in thread"
              title="Reply in thread"
              onMouseEnter={() => onPrefetchThread?.(message.id)}
              onPointerDown={() => onPrefetchThread?.(message.id)}
              onClick={() => {
                setTouchActionsOpen(false);
                onReplyThread(message.id);
              }}
              className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              <Icon name="MessageSquare" className="size-3.5" />
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Copy link"
            title={copiedLink ? "Copied link" : "Copy link"}
            onClick={() => {
              onCopyLink(message.id);
              setCopiedLink(true);
              setTouchActionsOpen(false);

              if (copyTimerRef.current !== null) {
                clearTimeout(copyTimerRef.current);
              }

              copyTimerRef.current = setTimeout(() => {
                setCopiedLink(false);
                copyTimerRef.current = null;
              }, 1500);
            }}
            className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            <Icon
              name={copiedLink ? "Check" : "Link"}
              className={`size-3.5 ${copiedLink ? "text-success-foreground" : ""}`}
            />
          </button>
          {onTogglePin ? (
            <button
              type="button"
              aria-label={message.pinned ? "Unpin message" : "Pin message"}
              title={message.pinned ? "Unpin" : "Pin"}
              onClick={() => {
                setTouchActionsOpen(false);
                onTogglePin(message.id, !message.pinned);
              }}
              className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              <Icon
                name={message.pinned ? "PinOff" : "Pin"}
                className="size-3.5"
              />
            </button>
          ) : null}
          {canEdit ? (
            <button
              type="button"
              aria-label="Edit message"
              title="Edit"
              onClick={() => {
                setTouchActionsOpen(false);
                setEditDraft(message.body);
                setEditing(true);
              }}
              className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
            >
              <Icon name="Edit" className="size-3.5" />
            </button>
          ) : null}
          {canDelete ? (
            <button
              type="button"
              aria-label="Delete message"
              title="Delete"
              onClick={() => {
                setTouchActionsOpen(false);
                setConfirmingDelete(true);
              }}
              className="rounded-md p-1 text-destructive-text hover:bg-surface-destructive"
            >
              <Icon name="Trash2" className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}

      {customEmojiOpen ? (
        <div
          ref={emojiPickerRef}
          className="absolute right-2 top-5 z-20 w-56 space-y-2 rounded-xl border border-border bg-card p-2 shadow-md"
        >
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
                className="rounded-md p-1 text-sm hover:bg-state-hover"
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
                    className="flex items-center justify-center rounded-md p-1 hover:bg-state-hover"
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
              className="w-full rounded-md bg-surface-recessed px-2 py-1 text-xs text-foreground placeholder:text-subtle-foreground focus:outline-none"
              autoFocus
            />
            <Button type="submit" size="sm">
              Add
            </Button>
          </form>
        </div>
      ) : null}
      </div>
    </ResourceContextMenu>
  );
});

export const ChannelTimeline = memo(function ChannelTimeline({
  messages,
  profilesById,
  mentionHandles,
  customEmojisByName,
  userGroupHandles,
  currentUserId,
  currentUserRole,
  channelName,
  channelTopic,
  isDm,
  lastReadSeq,
  individuallyReadMessageIds,
  highlightMessageId,
  hasMore,
  loadingMore,
  onLoadMore,
  onReplyThread,
  onPrefetchThread,
  onToggleReaction,
  onTogglePin,
  onEditMessage,
  onDeleteMessage,
  onCopyLink,
}: ChannelTimelineProps) {
  const [lightboxImage, setLightboxImage] = useState<AttachmentSummary | null>(
    null,
  );

  const [scrollState, setScrollState] = useState({
    scrollTop: 0,
    viewportHeight: 0,
  });

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const prevChannelIdRef = useRef<string | null>(null);
  const prevCountRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);

  const positionSlot = experimental_useViewStateSlot(
    TIMELINE_POSITION_SLOT,
    isTimelinePosition,
  );

  const positionRef = useRef<TimelinePosition | null>(null);
  const pendingPositionRef = useRef<TimelinePosition | null>(null);
  /** True until the timeline is shown, and again once it is hidden or removed. */
  const awayRef = useRef(true);
  const tailRef = useRef(0);

  /** Space below a message's row to the end of the timeline, or null when the row is not rendered. */
  const tailBelow = (messageId: string): number | null => {
    const container = scrollContainerRef.current;
    const row = document.getElementById(`team-chat-msg-${messageId}`);

    if (!container || !row || !container.contains(row)) return null;

    const rowBottom =
      row.getBoundingClientRect().bottom -
      container.getBoundingClientRect().top +
      container.scrollTop;

    return container.scrollHeight - rowBottom;
  };

  const recordPosition = () => {
    const container = scrollContainerRef.current;
    const lastMessage = messages.at(-1);

    if (!container || !lastMessage) return;
    positionRef.current = timelinePosition(container, {
      channelId: lastMessage.channelId,
      lastMessageId: lastMessage.id,
      tail: tailRef.current,
    });
  };

  const applyPosition = (
    container: HTMLElement,
    position: TimelinePosition,
  ) => {
    container.scrollTop = restoredScrollTop(
      container,
      position,
      tailBelow(position.lastMessageId),
    );
    nearBottomRef.current =
      container.scrollHeight - container.scrollTop - container.clientHeight <
      120;
  };

  // INVARIANT: this effect is declared before the message effect, so a position waiting to be restored is known when the messages are laid out.
  useLayoutEffect(() => {
    const arriving = awayRef.current;
    awayRef.current = false;

    if (arriving) {
      pendingPositionRef.current = positionSlot.read();
    } else {
      // INVARIANT: here the timeline stayed on screen while the history entry changed under it.
      const shownChannelId = prevChannelIdRef.current;

      const { apply, pending } = positionForEntryChange(
        positionSlot,
        (position) => position.channelId === shownChannelId,
      );

      const container = scrollContainerRef.current;
      pendingPositionRef.current = pending;

      if (apply && container && !highlightMessageId) {
        applyPosition(container, apply);
        lastScrollHeightRef.current = container.scrollHeight;
        lastScrollTopRef.current = container.scrollTop;
        recordPosition();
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

  useEffect(() => {
    const el = scrollContainerRef.current;

    if (!el || typeof ResizeObserver === "undefined") return;

    const updateHeight = () => {
      const nextHeight = el.clientHeight;

      setScrollState((prev) =>
        prev.viewportHeight === nextHeight
          ? prev
          : { ...prev, viewportHeight: nextHeight },
      );
    };

    updateHeight();

    const observer = new ResizeObserver(() => {
      updateHeight();
    });

    observer.observe(el);

    return () => {
      observer.disconnect();

      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!highlightMessageId) return;
    const el = document.getElementById(`team-chat-msg-${highlightMessageId}`);
    el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [highlightMessageId, messages.length]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const firstMsg = messages[0];
    const lastMsg = messages.at(-1);

    if (!lastMsg || !firstMsg) {
      prevLastMsgIdRef.current = null;
      prevFirstMsgIdRef.current = null;
      prevChannelIdRef.current = null;
      prevCountRef.current = 0;
      lastScrollHeightRef.current = 0;

      return;
    }

    const channelChanged = prevChannelIdRef.current !== lastMsg.channelId;

    const prepended =
      !channelChanged &&
      prevFirstMsgIdRef.current !== null &&
      firstMsg.id !== prevFirstMsgIdRef.current &&
      messages.length > prevCountRef.current;

    const wasEmpty = prevLastMsgIdRef.current === null || channelChanged;
    const appended = prevLastMsgIdRef.current !== lastMsg.id;

    prevChannelIdRef.current = lastMsg.channelId;
    prevFirstMsgIdRef.current = firstMsg.id;
    prevLastMsgIdRef.current = lastMsg.id;
    prevCountRef.current = messages.length;

    if (container) {
      if (prepended) {
        const delta = container.scrollHeight - lastScrollHeightRef.current;

        if (delta > 0) {
          container.scrollTop = lastScrollTopRef.current + delta;
        }
      } else if (
        !highlightMessageId &&
        (wasEmpty ||
          (appended &&
            (nearBottomRef.current || lastMsg.authorUserId === currentUserId)))
      ) {
        container.scrollTop = container.scrollHeight;
      }

      const pending = pendingPositionRef.current;

      // INVARIANT: a link to one message wins over the position last left in the channel.
      if (pending && pending.channelId === lastMsg.channelId) {
        pendingPositionRef.current = null;

        if (!highlightMessageId) applyPosition(container, pending);
      }

      tailRef.current = tailBelow(lastMsg.id) ?? tailRef.current;
      lastScrollHeightRef.current = container.scrollHeight;
      lastScrollTopRef.current = container.scrollTop;
      positionRef.current = timelinePosition(container, {
        channelId: lastMsg.channelId,
        lastMessageId: lastMsg.id,
        tail: tailRef.current,
      });
    }
    // oxlint-disable-next-line react/exhaustive-deps
  }, [currentUserId, highlightMessageId, messages]);

  const individuallyRead = useMemo(
    () => new Set(individuallyReadMessageIds),
    [individuallyReadMessageIds],
  );

  const firstUnreadId = useMemo(
    () =>
      messages.find(
        (m) =>
          m.seq > lastReadSeq &&
          m.authorUserId !== currentUserId &&
          !individuallyRead.has(m.id),
      )?.id,
    [messages, lastReadSeq, currentUserId, individuallyRead],
  );

  const shouldVirtualize =
    messages.length > VIRTUALIZE_THRESHOLD &&
    scrollState.viewportHeight > 0 &&
    !highlightMessageId;

  const startIdx = shouldVirtualize
    ? Math.max(
        0,
        Math.floor(scrollState.scrollTop / ESTIMATED_ROW_HEIGHT) -
          OVERSCAN_ROWS,
      )
    : 0;

  const endIdx = shouldVirtualize
    ? Math.min(
        messages.length,
        startIdx +
          Math.ceil(scrollState.viewportHeight / ESTIMATED_ROW_HEIGHT) +
          OVERSCAN_ROWS * 2,
      )
    : messages.length;

  const visibleMessages = shouldVirtualize
    ? messages.slice(startIdx, endIdx)
    : messages;

  const topSpacerHeight = shouldVirtualize
    ? startIdx * ESTIMATED_ROW_HEIGHT
    : 0;

  const bottomSpacerHeight = shouldVirtualize
    ? (messages.length - endIdx) * ESTIMATED_ROW_HEIGHT
    : 0;

  return (
    <div
      ref={scrollContainerRef}
      onScroll={(event) => {
        const el = event.currentTarget;
        lastScrollHeightRef.current = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        nearBottomRef.current =
          el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        recordPosition();

        if (
          messages.length > VIRTUALIZE_THRESHOLD &&
          scrollRafRef.current === null
        ) {
          scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = null;
            const currentEl = scrollContainerRef.current;

            if (!currentEl) return;
            setScrollState({
              scrollTop: currentEl.scrollTop,
              viewportHeight: currentEl.clientHeight,
            });
          });
        }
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
        <div className="mx-auto my-8 max-w-md rounded-xl border border-border bg-card p-5 text-center shadow-card">
          <div className="mx-auto mb-2 flex size-9 items-center justify-center rounded-full bg-surface-recessed text-muted-foreground">
            <Icon
              name={isDm ? "UserRound" : "MessageSquare"}
              className="size-4"
            />
          </div>
          <p className="text-sm font-semibold text-foreground">
            {channelName
              ? isDm
                ? `Start of your conversation with ${channelName}`
                : `Welcome to #${channelName}`
              : "No messages yet"}
          </p>
          {channelTopic ? (
            <p className="mt-1 text-xs text-muted-foreground">{channelTopic}</p>
          ) : null}
          <p className="mt-1.5 text-xs text-muted-foreground">
            No messages yet. Say hello to start the conversation.
          </p>
        </div>
      ) : (
        <>
          {topSpacerHeight > 0 ? (
            <div style={{ height: topSpacerHeight }} aria-hidden="true" />
          ) : null}
          {visibleMessages.map((message, offset) => {
            const index = startIdx + offset;
            const previous = index > 0 ? messages[index - 1]! : null;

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
                  <div className="my-4 flex items-center gap-3 text-caption font-medium text-muted-foreground">
                    <div className="h-px flex-1 bg-border-hairline" />
                    <span className="rounded-full bg-surface-recessed px-3 py-0.5">
                      {formatDayDivider(message.createdAt)}
                    </span>
                    <div className="h-px flex-1 bg-border-hairline" />
                  </div>
                ) : null}
                {showNewDivider ? (
                  <div className="my-3 flex items-center gap-3 text-2xs font-semibold uppercase tracking-wide text-destructive-text">
                    <div className="h-px flex-1 bg-destructive/40" />
                    <span className="rounded-full bg-surface-destructive px-2.5 py-0.5">
                      New messages
                    </span>
                    <div className="h-px flex-1 bg-destructive/40" />
                  </div>
                ) : null}
                <MessageRow
                  message={message}
                  grouped={grouped}
                  profilesById={profilesById}
                  mentionHandles={mentionHandles}
                  customEmojisByName={customEmojisByName}
                  userGroupHandles={userGroupHandles}
                  currentUserId={currentUserId}
                  currentUserRole={currentUserRole}
                  highlighted={highlightMessageId === message.id}
                  onReplyThread={onReplyThread}
                  onPrefetchThread={onPrefetchThread}
                  onToggleReaction={onToggleReaction}
                  onTogglePin={onTogglePin}
                  onEditMessage={onEditMessage}
                  onDeleteMessage={onDeleteMessage}
                  onCopyLink={onCopyLink}
                  onOpenLightbox={setLightboxImage}
                />
              </Fragment>
            );
          })}
          {bottomSpacerHeight > 0 ? (
            <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />
          ) : null}
        </>
      )}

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
});
