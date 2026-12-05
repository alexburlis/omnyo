import type { DisplayComment } from "../../shared/contract.js";
import type { WorkMember } from "../../shared/work-contract.js";
import { commentByline } from "./time.js";

export function commentAuthorName(
  comment: DisplayComment,
  currentUserId?: string,
  members: readonly WorkMember[] = [],
): string {
  if (comment.kind !== "user" || comment.authorUserId === null)
    return comment.authorName;

  if (comment.authorUserId === currentUserId) return "You";

  return (
    members.find((member) => member.userId === comment.authorUserId)
      ?.displayName ?? comment.authorName
  );
}

export function CommentAuthor({
  comment,
  onOpenThread,
  currentUserId,
  members,
  canOpenThread = true,
}: {
  comment: DisplayComment;
  onOpenThread: (threadId: string) => void;
  currentUserId?: string;
  members?: readonly WorkMember[];
  canOpenThread?: boolean;
}) {
  const byline = commentByline(comment);

  if (byline.kind === "thread-link") {
    if (!canOpenThread)
      return <span className="font-semibold">{byline.title}</span>;

    return (
      <button
        type="button"
        onClick={() => onOpenThread(byline.threadId)}
        className="truncate font-semibold text-primary hover:underline"
        title={byline.title}
      >
        {byline.title}
      </button>
    );
  }

  return (
    <span className="font-semibold">
      {commentAuthorName(comment, currentUserId, members)}
    </span>
  );
}
