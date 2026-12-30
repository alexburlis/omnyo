import type { Thread } from "@omnyo/domain";
import type { ThreadChildSummaryResponse } from "@omnyo/server-contract";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { formatChildThreadCount } from "@/lib/child-thread-copy";

export interface ThreadDeleteDialogTarget {
  thread: Thread;
  childSummaryState: "loading" | "ready" | "failed";
  childThreadCount?: number;
  handoffDeletion?: ThreadChildSummaryResponse["handoffDeletion"];
}

interface ThreadDeleteDialogProps {
  target: ThreadDeleteDialogTarget | null;
  pending?: boolean;
  onOpenChange: (open: boolean) => void;
  onDelete: (target: ThreadDeleteDialogTarget) => void;
}

export function ThreadDeleteDialog({
  target,
  pending = false,
  onOpenChange,
  onDelete,
}: ThreadDeleteDialogProps) {
  return (
    <ConfirmDeleteDialog open={target !== null} onOpenChange={onOpenChange}>
      {target ? (
        <ThreadDeleteDialogContent
          target={target}
          pending={pending}
          onOpenChange={onOpenChange}
          onDelete={onDelete}
        />
      ) : null}
    </ConfirmDeleteDialog>
  );
}

interface ThreadDeleteDialogContentProps {
  target: ThreadDeleteDialogTarget;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onDelete: (target: ThreadDeleteDialogTarget) => void;
}

export function ThreadDeleteDialogContent({
  target,
  pending,
  onOpenChange,
  onDelete,
}: ThreadDeleteDialogContentProps) {
  const { handoffDeletion } = target;

  const blocked =
    target.childSummaryState === "failed" ||
    Boolean(handoffDeletion && !handoffDeletion.token);

  const label = handoffDeletion
    ? handoffDeletion.members.length === 1
      ? "listed chat"
      : "listed chats"
    : "thread";

  return (
    <ConfirmDeleteDialogContent
      title={`Delete ${label}?`}
      description={
        <>
          {target.childSummaryState === "loading" ? (
            "Checking which chats will be deleted…"
          ) : target.childSummaryState === "failed" ? (
            "Omnyo couldn’t check which chats would be deleted. Cancel and try again."
          ) : handoffDeletion ? (
            <>
              {handoffDeletion.incomplete && (
                <span className="mb-2 block">
                  Omnyo couldn’t verify a handoff. Automatic deletion is paused.
                  Chats outside this list will stay.
                </span>
              )}
              {handoffDeletion.blockedReason}
              <span
                className="my-2 block max-h-[35vh] overflow-y-auto"
                role="list"
                aria-label="Chats selected for deletion"
              >
                {handoffDeletion.members.map((member) => (
                  <span
                    className="block break-all py-1"
                    role="listitem"
                    key={member.id}
                  >
                    <span className="font-semibold">{member.providerId}</span>{" "}
                    <span className="font-mono">{member.id}</span>
                    {member.dependent && " (dependent chat)"}
                  </span>
                ))}
              </span>
            </>
          ) : target.childThreadCount ? (
            <>
              Its{" "}
              <span className="font-semibold">
                {formatChildThreadCount(target.childThreadCount)}
              </span>{" "}
              will be deleted too.{" "}
            </>
          ) : null}
          {!blocked && "This action cannot be undone."}
        </>
      }
      confirmLabel={`Delete ${label}`}
      confirmDisabled={blocked}
      pending={pending}
      onConfirm={() => onDelete(target)}
      onCancel={() => onOpenChange(false)}
    />
  );
}
