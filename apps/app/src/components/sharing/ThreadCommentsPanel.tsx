import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";
import { Button } from "@omnyo/shared-ui/button";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { StatusBadge } from "@omnyo/shared-ui/status-row";
import { Textarea } from "@omnyo/shared-ui/textarea";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { TeamMemberSummary, ThreadComment } from "@omnyo/server-contract";
import {
  getSharingErrorMessage,
  isAmbiguousSharingError,
  resolveTeamMemberDisplay,
  useCreateThreadComment,
  useDeleteThreadComment,
  useResourceVisibility,
  useSharingOperations,
  useSharingRealtimeSignals,
  useThreadComments,
  useUpdateThreadComment,
} from "@/lib/sharing";
import { useTeamMe, useTeamMembers } from "@/lib/team";

export interface ThreadCommentsPanelProps {
  threadId: string;
  focusRequestCount?: number;
  className?: string;
}

function formatCommentTimestamp(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

export function ThreadCommentsPanel({
  threadId,
  focusRequestCount = 0,
  className,
}: ThreadCommentsPanelProps) {
  const teamMe = useTeamMe().data;
  const hasTeam = Boolean(teamMe?.hasTeam);

  useSharingRealtimeSignals({
    resourceKind: "thread",
    resourceId: threadId,
    enabled: hasTeam,
  });

  const visibilityQuery = useResourceVisibility("thread", threadId, {
    enabled: hasTeam,
  });

  const commentsQuery = useThreadComments(threadId, {
    enabled: hasTeam,
  });

  const membersQuery = useTeamMembers({
    enabled: hasTeam,
  });

  const operations = useSharingOperations("thread", threadId);

  const createComment = useCreateThreadComment({ threadId });
  const updateComment = useUpdateThreadComment({ threadId });
  const deleteComment = useDeleteThreadComment({ threadId });

  const [draft, setDraft] = useState("");
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");

  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
    null,
  );

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const activeComments = useMemo(
    () =>
      (commentsQuery.data?.comments ?? []).filter(
        (comment) => comment.deletedAt === null,
      ),
    [commentsQuery.data?.comments],
  );

  const membersById = useMemo(() => {
    const map = new Map<string, TeamMemberSummary>();

    for (const member of membersQuery.data?.members ?? []) {
      map.set(member.userId, member);
    }

    return map;
  }, [membersQuery.data?.members]);

  const effectivePermission = visibilityQuery.data?.effectivePermission ?? null;

  const canComment =
    effectivePermission === "owner" ||
    effectivePermission === "edit" ||
    effectivePermission === "comment";

  const isOwner = effectivePermission === "owner";
  const currentUserId = teamMe?.userId ?? "";

  useEffect(() => {
    if (focusRequestCount > 0 && canComment) {
      composerRef.current?.focus();
    }
  }, [canComment, focusRequestCount]);

  if (!hasTeam && activeComments.length === 0) {
    return null;
  }

  const hasCheckingComment = Object.values(operations.pendingCommentIds).some(
    (phase) => phase === "checking",
  );

  const handleSubmitNew = async () => {
    const trimmed = draft.trim();

    if (!trimmed || !canComment) {
      return;
    }

    const previousDraft = draft;
    setErrorMessage(null);
    setDraft("");

    try {
      await createComment.mutateAsync({
        body: trimmed,
        kind: "comment",
        authorUserId: currentUserId,
      });
    } catch (error) {
      if (!isAmbiguousSharingError(error)) {
        setDraft(previousDraft);
        setErrorMessage(getSharingErrorMessage(error));
      }
    }
  };

  const handleStartEdit = (comment: ThreadComment) => {
    setErrorMessage(null);
    setEditingCommentId(comment.id);
    setEditingBody(comment.body);
  };

  const handleCancelEdit = () => {
    setEditingCommentId(null);
    setEditingBody("");
  };

  const handleSaveEdit = async (comment: ThreadComment) => {
    const trimmed = editingBody.trim();

    if (!trimmed) {
      return;
    }

    if (trimmed === comment.body) {
      handleCancelEdit();

      return;
    }

    setErrorMessage(null);
    const previousEditingId = comment.id;
    const previousEditingBody = editingBody;
    setEditingCommentId(null);
    setEditingBody("");

    try {
      await updateComment.mutateAsync({
        commentId: comment.id,
        body: trimmed,
      });
    } catch (error) {
      if (!isAmbiguousSharingError(error)) {
        setEditingCommentId(previousEditingId);
        setEditingBody(previousEditingBody);
        setErrorMessage(getSharingErrorMessage(error));
      }
    }
  };

  const handleDelete = async (commentId: string) => {
    setErrorMessage(null);
    setConfirmingDeleteId(null);

    if (editingCommentId === commentId) {
      handleCancelEdit();
    }

    try {
      await deleteComment.mutateAsync({ commentId });
    } catch (error) {
      if (!isAmbiguousSharingError(error)) {
        setErrorMessage(getSharingErrorMessage(error));
      }
    }
  };

  return (
    <div
      data-thread-comments-panel=""
      className={cn("flex min-h-0 flex-1 flex-col gap-3 p-3", className)}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Icon
            name="MessageSquare"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="text-xs font-semibold text-foreground">
            Comments
          </span>
          {activeComments.length > 0 ? (
            <span className="text-xs tabular-nums text-muted-foreground">
              ({activeComments.length})
            </span>
          ) : null}
        </div>
        {hasCheckingComment ? (
          <StatusBadge tone="pending">Checking status</StatusBadge>
        ) : null}
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-xs text-destructive-text"
        >
          <span className="min-w-0 flex-1">{errorMessage}</span>
          <button
            type="button"
            aria-label="Dismiss comment error"
            onClick={() => setErrorMessage(null)}
            className={cn(
              "shrink-0 cursor-pointer rounded p-0.5 text-destructive-text hover:bg-destructive/12",
              CONTROL_HOVER_TRANSITION,
              FOCUS_RING_CLASS,
            )}
          >
            <Icon name="X" className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {commentsQuery.isLoading && activeComments.length === 0 ? (
          <p className="py-4 text-xs text-muted-foreground">
            Loading comments...
          </p>
        ) : commentsQuery.isError && activeComments.length === 0 ? (
          <div className="flex items-center justify-between gap-2 py-2">
            <p className="text-xs text-destructive-text">
              {getSharingErrorMessage(commentsQuery.error)}
            </p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void commentsQuery.refetch()}
            >
              Try again
            </Button>
          </div>
        ) : activeComments.length === 0 ? (
          <p className="py-4 text-xs text-muted-foreground">
            {canComment
              ? "No comments yet. Leave a note for teammates."
              : "No comments on this chat yet."}
          </p>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {activeComments.map((comment) => {
              const display = resolveTeamMemberDisplay(
                membersById.get(comment.authorUserId),
                comment.authorUserId,
              );

              const pendingAction = operations.pendingCommentIds[comment.id];

              const isAuthor =
                currentUserId.length > 0 &&
                comment.authorUserId === currentUserId;

              const canEditRow = isAuthor && canComment;
              const canDeleteRow = isOwner || (isAuthor && canComment);
              const isEditing = editingCommentId === comment.id;

              const isRowBusy =
                pendingAction === "checking" || pendingAction === "deleting";

              return (
                <li
                  key={comment.id}
                  data-comment-id={comment.id}
                  className="rounded-lg border border-border-hairline bg-surface-recessed/50 px-2.5 py-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Avatar className="size-5 shrink-0">
                        {display.avatarUrl ? (
                          <AvatarImage
                            src={display.avatarUrl}
                            alt={display.name}
                          />
                        ) : null}
                        <AvatarFallback className="text-2xs font-medium text-muted-foreground">
                          {display.initials}
                        </AvatarFallback>
                      </Avatar>
                      <span className="truncate text-xs font-medium text-foreground">
                        {display.name}
                      </span>
                      <span className="shrink-0 text-2xs text-subtle-foreground">
                        {formatCommentTimestamp(comment.createdAt)}
                        {comment.updatedAt > comment.createdAt
                          ? " · edited"
                          : ""}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {pendingAction === "creating" ||
                      pendingAction === "updating" ? (
                        <span className="text-2xs text-muted-foreground">
                          Saving...
                        </span>
                      ) : null}

                      {canEditRow && !isEditing ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          disabled={isRowBusy}
                          aria-label={`Edit comment by ${display.name}`}
                          onClick={() => handleStartEdit(comment)}
                        >
                          <Icon
                            name="Edit"
                            className="size-3"
                            aria-hidden="true"
                          />
                        </Button>
                      ) : null}

                      {canDeleteRow && !isEditing ? (
                        confirmingDeleteId === comment.id ? (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={isRowBusy}
                              onClick={() => setConfirmingDeleteId(null)}
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="xs"
                              disabled={isRowBusy}
                              aria-label={`Confirm delete comment by ${display.name}`}
                              onClick={() => handleDelete(comment.id)}
                            >
                              Delete
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={isRowBusy}
                            aria-label={`Delete comment by ${display.name}`}
                            onClick={() => setConfirmingDeleteId(comment.id)}
                          >
                            <Icon
                              name="Trash2"
                              className="size-3"
                              aria-hidden="true"
                            />
                          </Button>
                        )
                      ) : null}
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="mt-2 flex flex-col gap-2">
                      <Textarea
                        aria-label="Edit comment"
                        value={editingBody}
                        rows={2}
                        onChange={(event) => setEditingBody(event.target.value)}
                        onKeyDown={(event) => {
                          if (
                            event.key === "Enter" &&
                            (event.metaKey || event.ctrlKey)
                          ) {
                            event.preventDefault();
                            void handleSaveEdit(comment);
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            handleCancelEdit();
                          }
                        }}
                        className="min-h-16 text-xs"
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={handleCancelEdit}
                          className="h-7 px-2 text-xs"
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={editingBody.trim().length === 0}
                          onClick={() => handleSaveEdit(comment)}
                          className="h-7 px-2.5 text-xs"
                        >
                          Save
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">
                      {comment.body}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {canComment ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmitNew();
          }}
          className="flex flex-col gap-2 border-t border-border-hairline pt-2.5"
        >
          <Textarea
            ref={composerRef}
            aria-label="Add a comment"
            placeholder="Write a comment..."
            value={draft}
            rows={2}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleSubmitNew();
              }
            }}
            className="min-h-16 text-xs"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-subtle-foreground">
              {effectivePermission === "comment"
                ? "Read-only chat with comments enabled"
                : "Cmd/Ctrl+Enter to send"}
            </span>
            <Button
              type="submit"
              size="sm"
              disabled={draft.trim().length === 0}
              className="h-7 px-3 text-xs"
            >
              Comment
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
