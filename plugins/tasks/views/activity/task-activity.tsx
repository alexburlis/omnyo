import { Switch } from "@/components/ui/switch";
import { useMemo, useRef, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowUp02Icon from "@hugeicons/core-free-icons/ArrowUp02Icon";
import AttachmentIcon from "@hugeicons/core-free-icons/AttachmentIcon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Notification02Icon from "@hugeicons/core-free-icons/Notification02Icon";
import NotificationOff02Icon from "@hugeicons/core-free-icons/NotificationOff02Icon";
import { Button } from "@/components/ui/button";
import { ResourceContextMenu } from "@/components/ui/resource-list";
import { isContainerContextMenuTarget } from "@/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { TasksEditor } from "../../editor/tasks-editor.js";
import { Hint } from "../../components/hint.js";
import {
  experimental_copyToClipboard,
  experimental_useAppNavigate,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import { commentByline } from "./time.js";
import {
  useMentionItems,
  useTasksQuery,
  useTasksRpc,
  useWorkSession,
} from "../../shell/data.js";
import { Lightbox } from "../detail/attachments.js";
import {
  StagedAttachmentChip,
  settleStagedUploads,
  stageFiles,
  uploadStagedAttachments,
  useStagedAttachmentRetry,
  type StagedAttachment,
} from "../../components/staged-attachments.js";
import { attachmentDownloadUrl } from "../../shared/attachments.js";
import type {
  Attachment,
  Comment,
  DisplayComment,
} from "../../shared/contract.js";
import { errorMessage } from "../../shared/errors.js";
import {
  formatFileSize,
  formatRelativeTime,
  splitSystemBody,
  useNowTick,
} from "./time.js";
import { CommentAuthor, commentAuthorName } from "./comment-author.js";
import { CommentProviderAvatar } from "./provider-logo.js";

interface FeedEntry {
  comment: DisplayComment;
  attachments: Attachment[];
}

export function activityFeedEntries(
  comments: readonly DisplayComment[],
  attachments: readonly Attachment[],
): FeedEntry[] {
  const attachmentsByCommentId = new Map<string, Attachment[]>();

  for (const attachment of attachments) {
    if (attachment.commentId === null) continue;
    const entries = attachmentsByCommentId.get(attachment.commentId);

    if (entries === undefined) {
      attachmentsByCommentId.set(attachment.commentId, [attachment]);
    } else {
      entries.push(attachment);
    }
  }

  return comments.map((comment) => ({
    comment,
    attachments: attachmentsByCommentId.get(comment.id) ?? [],
  }));
}

function useActivityFeed(taskId: string) {
  return useTasksQuery<FeedEntry[]>(
    async (rpc) => {
      const [{ comments }, { attachments }] = await Promise.all([
        rpc.call("listComments", { taskId }),
        rpc.call("listAttachments", { commentsOfTaskId: taskId }),
      ]);

      return activityFeedEntries(comments, attachments);
    },
    ["comments:changed", "tasks:changed"],
    [taskId],
    { relevantTaskIds: [taskId] },
  );
}

type AgentNotificationTarget =
  | { kind: "ready"; title: string }
  | { kind: "none" }
  | { kind: "unavailable" };

export function agentNotificationTarget(
  comments: readonly DisplayComment[],
): AgentNotificationTarget {
  let latest: DisplayComment | undefined;

  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index];

    if (comment?.kind === "agent") {
      latest = comment;
      break;
    }
  }

  if (!latest) return { kind: "none" };

  if (latest.threadId === null || latest.threadTitle === null) {
    return { kind: "unavailable" };
  }

  return { kind: "ready", title: latest.threadTitle };
}

function UserAvatar({ name }: { name: string }) {
  const initial = (name.trim()[0] ?? "S").toUpperCase();

  return (
    <span
      aria-hidden
      className="z-[1] mt-px flex size-[22px] shrink-0 items-center justify-center rounded-full bg-attention text-2xs font-bold text-background outline outline-2 outline-background"
    >
      {initial}
    </span>
  );
}

function FileAttachmentCard({ attachment }: { attachment: Attachment }) {
  return (
    <a
      href={attachmentDownloadUrl(attachment.id)}
      download={attachment.fileName}
      title={`${attachment.fileName} · ${formatFileSize(attachment.sizeBytes)}`}
      className="inline-flex min-w-0 max-w-60 items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs shadow-2xs hover:border-input hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-secondary text-muted-foreground">
        <HugeiconsIcon icon={File01Icon} className="size-3.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate">{attachment.fileName}</span>
        <small className="block text-2xs text-muted-foreground">
          {formatFileSize(attachment.sizeBytes)}
        </small>
      </span>
    </a>
  );
}

function ImageAttachmentFigure({
  attachment,
  onOpenImage,
}: {
  attachment: Attachment;
  onOpenImage: (attachment: Attachment) => void;
}) {
  return (
    <ResourceContextMenu
      label={attachment.fileName}
      items={[
        {
          label: "View image",
          icon: "Eye",
          onSelect: () => onOpenImage(attachment),
        },
        {
          label: "Copy file name",
          icon: "Copy",
          onSelect: () => {
            void experimental_copyToClipboard({
              text: attachment.fileName,
            }).then((ok) => {
              if (ok) toast.success("Copied file name");
            });
          },
        },
      ]}
    >
      <figure className="relative m-0 flex min-w-0 max-w-full flex-col">
        <button
          type="button"
          aria-label={`View ${attachment.fileName}`}
          title={attachment.fileName}
          className="block max-w-[211px] rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @2xl:max-w-[282px]"
          onClick={() => onOpenImage(attachment)}
        >
          <img
            src={attachmentDownloadUrl(attachment.id)}
            alt={attachment.fileName}
            className="h-24 w-auto min-w-15 max-w-full cursor-zoom-in rounded-md border border-border bg-muted object-cover hover:border-input @2xl:h-32 @2xl:min-w-20"
          />
        </button>
        <figcaption
          title={attachment.fileName}
          className="mt-0.5 w-0 min-w-full truncate px-1 text-center text-2xs text-muted-foreground"
        >
          {attachment.fileName}
        </figcaption>
      </figure>
    </ResourceContextMenu>
  );
}

export function AttachmentTracks({
  attachments,
  onOpenImage,
}: {
  attachments: Attachment[];
  onOpenImage: (attachment: Attachment) => void;
}) {
  const files = attachments.filter((attachment) => !attachment.isImage);
  const images = attachments.filter((attachment) => attachment.isImage);

  return (
    <div className="mt-1.5">
      {files.length > 0 ? (
        <div className="flex flex-wrap items-start gap-1.5">
          {files.map((attachment) => (
            <FileAttachmentCard key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}
      {images.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap items-start gap-x-2.5 gap-y-2",
            files.length > 0 && "mt-2",
          )}
        >
          {images.map((attachment) => (
            <ImageAttachmentFigure
              key={attachment.id}
              attachment={attachment}
              onOpenImage={onOpenImage}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SystemEvent({ comment, nowMs }: { comment: Comment; nowMs: number }) {
  return (
    <div className="relative z-[1] my-2 flex items-center gap-2 text-xs text-muted-foreground">
      <span
        aria-hidden
        className="mx-1.75 size-2 shrink-0 rounded-full border-2 border-muted bg-card"
      />
      <span className="min-w-0 truncate">
        {splitSystemBody(comment.body, comment.authorName).map(
          (segment, index) =>
            segment.bold ? (
              <span key={index} className="font-medium text-foreground">
                {segment.text}
              </span>
            ) : (
              <span key={index}>{segment.text}</span>
            ),
        )}
        <span className="text-subtle-foreground">
          {" · "}
          {formatRelativeTime(comment.createdAt, nowMs)}
        </span>
      </span>
    </div>
  );
}

function CommentCard({ entry, nowMs }: { entry: FeedEntry; nowMs: number }) {
  const { comment, attachments } = entry;
  const agent = comment.kind === "agent";
  const session = useWorkSession().data;

  const displayName = commentAuthorName(
    comment,
    session?.currentUser.userId,
    session?.members,
  );

  const canOpenAuthorThread =
    !agent ||
    comment.authorUserId === null ||
    comment.authorUserId === session?.currentUser.userId;

  const navigate = experimental_useAppNavigate();
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const byline = commentByline(comment);

  return (
    <ResourceContextMenu
      label={displayName}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
      items={[
        ...(byline.kind === "thread-link"
          ? [
              {
                label: "Open thread",
                icon: "ArrowUpRight" as const,
                disabled: !canOpenAuthorThread,
                onSelect: () =>
                  navigate.toThread(byline.threadId, {
                    experimental_userInitiated: true,
                  }),
              },
            ]
          : []),
        {
          label: "Copy comment",
          icon: "Copy",
          onSelect: () => {
            void experimental_copyToClipboard({ text: comment.body }).then(
              (ok) => {
                if (ok) toast.success("Copied comment");
              },
            );
          },
        },
      ]}
    >
      <div className="relative mb-3.5 flex gap-2.5">
        {agent ? (
          <CommentProviderAvatar provider={comment.provider} />
        ) : (
          <UserAvatar name={displayName} />
        )}
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex items-baseline gap-1.5 text-xs">
            <CommentAuthor
              comment={comment}
              currentUserId={session?.currentUser.userId}
              members={session?.members}
              canOpenThread={canOpenAuthorThread}
              onOpenThread={(threadId) =>
                navigate.toThread(threadId, {
                  experimental_userInitiated: true,
                })
              }
            />
            {agent && comment.presetName ? (
              <span className="rounded-sm bg-secondary px-1 py-px text-2xs font-semibold text-muted-foreground">
                {comment.presetName}
              </span>
            ) : null}
            <time className="text-2xs text-muted-foreground">
              {formatRelativeTime(comment.createdAt, nowMs)}
            </time>
          </div>
          <TasksEditor
            value={comment.body}
            onChange={() => {}}
            readOnly
            variant="comment"
            onOpenThread={(threadId) =>
              navigate.toThread(threadId, { experimental_userInitiated: true })
            }
          />
          {attachments.length > 0 ? (
            <AttachmentTracks
              attachments={attachments}
              onOpenImage={setLightbox}
            />
          ) : null}
          <Lightbox attachment={lightbox} onClose={() => setLightbox(null)} />
          {comment.kind === "user" && comment.notifiedCount > 0 ? (
            <div className="mt-1 flex items-center gap-1 text-2xs font-medium text-foreground">
              <HugeiconsIcon
                icon={Notification02Icon}
                className="size-2.5 text-success-foreground"
              />
              Sent to the agent that last replied
            </div>
          ) : null}
        </div>
      </div>
    </ResourceContextMenu>
  );
}

interface ComposerProps {
  taskId: string;
  notificationTarget: AgentNotificationTarget;
  onOptimisticSend?: (comment: DisplayComment) => {
    confirm: (saved: Comment, attachments: Attachment[]) => void;
    rollback: () => void;
  };
}

export function CommentComposer({
  taskId,
  notificationTarget,
  onOptimisticSend,
}: ComposerProps) {
  const rpc = useTasksRpc();
  const session = useWorkSession().data;
  const owner = session?.currentUser.role === "owner";
  const canUpload = session?.capabilities.uploadAttachments === true;
  const navigate = experimental_useAppNavigate();
  const mentionItems = useMentionItems();
  const [body, setBody] = useState("");
  const [notify, setNotify] = useState(true);
  const [pendingFiles, setPendingFiles] = useState<StagedAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const stagedRef = useRef<StagedAttachment[]>([]);

  const staged = canUpload
    ? pendingFiles.filter((entry) => entry.status === "staged")
    : [];

  stagedRef.current = staged;

  const canSend =
    session !== undefined && (body.trim().length > 0 || staged.length > 0);

  const removeFile = (id: number) =>
    setPendingFiles((files) => files.filter((entry) => entry.id !== id));

  const retryUpload = useStagedAttachmentRetry(setPendingFiles, () =>
    setError(null),
  );

  const send = () => {
    if (!session) return;
    const text = bodyRef.current.trim();
    const filesToUpload = stagedRef.current;

    if (text.length === 0 && filesToUpload.length === 0) return;
    bodyRef.current = "";
    stagedRef.current = [];
    setBody("");
    setError(null);
    setPendingFiles((files) =>
      files.filter((entry) => entry.status !== "staged"),
    );

    const optimisticEntry = onOptimisticSend?.({
      id: `optimistic_cmt_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      taskId,
      kind: "user",
      authorName: "You",
      authorUserId: session.currentUser.userId,
      presetName: null,
      threadId: null,
      body: text,
      notifiedCount: 0,
      createdAt: new Date().toISOString(),
      threadTitle: null,
      provider: null,
    });

    void rpc
      .call("createComment", {
        taskId,
        body: text,
        notify: owner && notify && notificationTarget.kind === "ready",
        allowEmptyBody: text.length === 0,
      })
      .then(
        async ({ comment }) => {
          if (filesToUpload.length === 0) {
            optimisticEntry?.confirm(comment, []);

            return;
          }

          const failed = await uploadStagedAttachments(filesToUpload, {
            commentId: comment.id,
          });

          const uploadedIds = new Set(failed.map((entry) => entry.id));

          if (failed.length > 0) {
            setPendingFiles((files) => [
              ...files,
              ...settleStagedUploads(filesToUpload, filesToUpload, failed),
            ]);
            setError(
              `The comment posted, but ${failed.length} attachment${failed.length > 1 ? "s" : ""} failed to upload — retry below.`,
            );
          }

          optimisticEntry?.confirm(
            comment,
            filesToUpload
              .filter((entry) => !uploadedIds.has(entry.id))
              .map((entry) => ({
                id: `optimistic_att_${entry.id}`,
                taskId,
                commentId: comment.id,
                fileName: entry.file.name,
                mime: entry.file.type || "application/octet-stream",
                sizeBytes: entry.file.size,
                isImage: entry.file.type.startsWith("image/"),
                createdAt: comment.createdAt,
              })),
          );
        },
        (cause: unknown) => {
          optimisticEntry?.rollback();
          setBody((current) => (current === "" ? text : current));

          if (filesToUpload.length > 0) {
            setPendingFiles((files) => [...filesToUpload, ...files]);
          }

          setError(errorMessage(cause));
        },
      );
  };

  return (
    <div className="mt-3.5 rounded-lg border border-border bg-card px-3.5 pb-2.5 pt-3 shadow-2xs transition-colors focus-within:border-input focus-within:ring-1 focus-within:ring-ring">
      <TasksEditor
        value={body}
        onChange={setBody}
        variant="comment"
        placeholder="Leave a comment. Type @ to link a task or chat."
        className="min-h-11"
        mentionItems={mentionItems}
        onOpenThread={(threadId) =>
          navigate.toThread(threadId, { experimental_userInitiated: true })
        }
        onSubmit={() => void send()}
      />
      {pendingFiles.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {pendingFiles.map((entry) => (
            <StagedAttachmentChip
              key={entry.id}
              entry={entry}
              onRemove={() => removeFile(entry.id)}
              onRetry={
                entry.status === "failed"
                  ? () => void retryUpload(entry)
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}
      {error ? (
        <div className="mt-2 text-xs text-destructive-text">{error}</div>
      ) : null}
      <div className="mt-2 flex items-center gap-1.5">
        {owner ? (
          <AgentNotificationControl
            target={notificationTarget}
            checked={notify}
            onCheckedChange={setNotify}
          />
        ) : null}
        {canUpload ? (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];

                if (files.length > 0)
                  setPendingFiles((current) => [
                    ...current,
                    ...stageFiles(files),
                  ]);
                event.target.value = "";
              }}
            />
            <Hint label="Attach files to this comment">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Attach file"
                className="shrink-0 text-muted-foreground"
                onClick={() => fileInputRef.current?.click()}
              >
                <HugeiconsIcon icon={AttachmentIcon} className="size-3.5" />
              </Button>
            </Hint>
          </>
        ) : null}
        <Button
          type="button"
          size="xs"
          aria-label="Comment"
          disabled={!canSend}
          className="shrink-0"
          onClick={() => void send()}
        >
          <HugeiconsIcon icon={ArrowUp02Icon} className="size-3.5" />
          Comment
        </Button>
      </div>
    </div>
  );
}

export function AgentNotificationControl({
  target,
  checked,
  onCheckedChange,
}: {
  target: AgentNotificationTarget;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const session = useWorkSession().data;

  if (session?.currentUser.role !== "owner") return null;
  const enabled = target.kind === "ready";
  const on = enabled && checked;

  const label =
    target.kind === "ready"
      ? `Notify ${target.title}`
      : target.kind === "none"
        ? "No prior agent reply to notify"
        : "Latest responding agent can’t be notified";

  const hint =
    target.kind === "ready"
      ? on
        ? `Your comment is also sent to ${target.title}. Click to keep it on the task only.`
        : `Your comment stays on the task. Click to also send it to ${target.title}.`
      : target.kind === "none"
        ? "No agent has replied on this task yet, so there is no one to notify."
        : "The agent that last replied can’t receive messages right now.";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Switch asChild checked={on}>
          <Button
            type="button"
            size={enabled ? "xs" : "icon-xs"}
            variant={on ? "soft" : "ghost"}
            aria-disabled={!enabled}
            aria-label={label}
            onClick={() => {
              if (enabled) onCheckedChange(!checked);
            }}
            className={cn(
              "mr-auto min-w-0 max-w-56 shrink",
              on ? "text-foreground" : "text-muted-foreground",
              !enabled &&
                "cursor-not-allowed opacity-60 hover:bg-transparent hover:text-muted-foreground",
            )}
          >
            <HugeiconsIcon
              icon={on ? Notification02Icon : NotificationOff02Icon}
              className="size-3.5 shrink-0"
            />
            {enabled ? (
              <span aria-hidden="true" className="truncate">
                {on ? "Notify agent" : "Don't notify agent"}
              </span>
            ) : null}
          </Button>
        </Switch>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-64">
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}

interface TaskActivityProps {
  taskId: string;
}

export function TaskActivity({ taskId }: TaskActivityProps) {
  const feed = useActivityFeed(taskId);
  const nowMs = useNowTick();
  const entries = useMemo(() => feed.data ?? [], [feed.data]);

  const notificationTarget = useMemo(
    () => agentNotificationTarget(entries.map((entry) => entry.comment)),
    [entries],
  );

  const handleOptimisticSend = (optimisticComment: DisplayComment) => {
    feed.beginMutation();
    feed.mutate((current) => [
      ...(current ?? []),
      { comment: optimisticComment, attachments: [] },
    ]);

    return {
      confirm: (saved: Comment, savedAttachments: Attachment[]) => {
        feed.mutate((current) => {
          const list = current ?? [];

          const hasOptimistic = list.some(
            (entry) => entry.comment.id === optimisticComment.id,
          );

          const resolved: FeedEntry = {
            comment: {
              ...saved,
              threadTitle: optimisticComment.threadTitle,
              provider: optimisticComment.provider,
            },
            attachments: savedAttachments,
          };

          return hasOptimistic
            ? list.map((entry) =>
                entry.comment.id === optimisticComment.id ? resolved : entry,
              )
            : [...list, resolved];
        });
        feed.endMutation();
      },
      rollback: () => {
        feed.mutate((current) =>
          (current ?? []).filter(
            (entry) => entry.comment.id !== optimisticComment.id,
          ),
        );
        feed.endMutation();
      },
    };
  };

  return (
    <section aria-label="Activity">
      <div className="mt-6 border-t border-border-hairline" />
      <h2 className="pb-3 pt-4 text-sm font-semibold">Activity</h2>
      <div
        className={cn(
          "relative",
          entries.length > 0 &&
            "before:absolute before:bottom-1.5 before:left-2.75 before:top-1.5 before:w-px before:bg-border-hairline",
        )}
      >
        {feed.error ? (
          <div className="text-xs text-destructive-text">{feed.error}</div>
        ) : null}
        {entries.length === 0 && !feed.isLoading && !feed.error ? (
          <div className="text-xs text-muted-foreground">No activity yet.</div>
        ) : null}
        {entries.map((entry) =>
          entry.comment.kind === "system" ? (
            <SystemEvent
              key={entry.comment.id}
              comment={entry.comment}
              nowMs={nowMs}
            />
          ) : (
            <CommentCard key={entry.comment.id} entry={entry} nowMs={nowMs} />
          ),
        )}
      </div>
      <CommentComposer
        taskId={taskId}
        notificationTarget={notificationTarget}
        onOptimisticSend={handleOptimisticSend}
      />
    </section>
  );
}
