import { useEffect, type ReactNode } from "react";
import type { ThreadQueuedMessage } from "@omnyo/domain";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { QueuedMessagesCountPill } from "@/components/promptbox/banner/QueuedMessagesCountPill";
import {
  getPendingQueuedMessagesDrawerHeight,
  getQueuedMessagesCollapsedHeight,
  getQueuedMessagesDrawerHeight,
  getQueuedMessagesSummaryHeight,
  QUEUED_MESSAGES_COLLAPSED_HEIGHT,
} from "@/components/promptbox/banner/queued-messages-layout";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import { defineSplit, SplitLoadFailure } from "@/lib/define-split";
import type { QueuedMessageReorderRequest } from "@/lib/queued-message-reorder";

export type QueuedMessageProcessingAction = "send" | "edit" | "delete";

export type QueuedMessageSendAction = "send-now" | "steer-when-ready";

export interface QueuedMessageGroupBoundaryRequest {
  expectedGroupedPrefixQueuedMessageIds: string[];
  groupBoundaryQueuedMessageId: string;
}

export interface QueuedMessageEditRequest {
  queuedMessageId: string;
  queuedMessageIndex: number;
}

export interface QueuedMessageInlineEditor {
  content: ReactNode;
  queuedMessageId: string;
  queuedMessageIndex: number;
  onDismiss: () => void;
}

export interface QueuedMessagesListProps {
  attachedToComposer: boolean;
  queuedMessages: readonly ThreadQueuedMessage[];
  resolveMentionLink?: PromptMentionLinkResolver;
  sendAction: QueuedMessageSendAction;
  sendDisabled: boolean;
  actionDisabled: boolean;
  processingMessageId: string | null;
  processingAction: QueuedMessageProcessingAction | null;
  inlineEditor?: QueuedMessageInlineEditor;
  onSend: (id: string) => void;
  onReorder: (request: QueuedMessageReorderRequest) => void;
  onSetGroupBoundary: (request: QueuedMessageGroupBoundaryRequest) => void;
  onEdit: (request: QueuedMessageEditRequest) => void;
  onDelete: (id: string) => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  waitingStartThreadId?: string;
}

function QueuedMessagesCardFrame({
  attached,
  children,
  expanded,
  height,
  queuedMessageCount,
}: {
  attached: boolean;
  children: ReactNode;
  expanded: boolean;
  height: number;
  queuedMessageCount: number;
}) {
  return (
    <PromptStackCard
      ariaLabel="Queued messages"
      attachedToComposer={attached}
      style={{ height }}
      className={cn(
        "relative z-10 flex min-h-0 flex-col overflow-hidden rounded-2xl bg-surface-raised-solid shadow-lift",
        !attached && "mb-0 pb-4",
        !expanded && queuedMessageCount > 1 && "pb-0",
      )}
    >
      {queuedMessageCount > 1 ? (
        <header
          className={cn(
            "relative z-30 flex min-h-10 shrink-0 items-center gap-2 px-3 text-xs text-muted-foreground",
            expanded && "border-b border-border/35",
          )}
        >
          <Icon name="ListEnd" className="size-4 shrink-0" aria-hidden />
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <QueuedMessagesCountPill arrivals={0} count={queuedMessageCount} />
            <span className="truncate">queued messages</span>
          </span>
        </header>
      ) : null}
      {children}
    </PromptStackCard>
  );
}

const LOADING_ROW_WIDTHS = ["w-3/4", "w-1/2", "w-2/3"];

function QueuedMessagesLoadingStatus({
  expanded,
  queuedMessageCount,
}: {
  expanded: boolean;
  queuedMessageCount: number;
}) {
  const showRows = expanded || queuedMessageCount <= 1;

  return (
    <div
      role="status"
      aria-label="Loading queued messages"
      className="min-h-0 flex-1 overflow-hidden"
    >
      {showRows
        ? LOADING_ROW_WIDTHS.slice(
            0,
            expanded ? Math.max(1, queuedMessageCount) : 1,
          ).map((width) => (
            <div key={width} className="flex h-[33px] items-center px-3.5">
              <Skeleton className={cn("h-3 rounded-sm", width)} />
            </div>
          ))
        : null}
    </div>
  );
}

function isAttachedToComposer({
  attachedToComposer,
  inlineEditor,
}: QueuedMessagesListProps): boolean {
  return attachedToComposer && inlineEditor === undefined;
}

function QueuedMessagesListLoading(props: QueuedMessagesListProps) {
  const attached = isAttachedToComposer(props);
  const count = props.queuedMessages.length;

  return (
    <QueuedMessagesCardFrame
      attached={attached}
      expanded={props.expanded}
      height={
        props.expanded
          ? getQueuedMessagesDrawerHeight(props)
          : count > 1
            ? getQueuedMessagesSummaryHeight(attached)
            : getQueuedMessagesCollapsedHeight(props)
      }
      queuedMessageCount={count}
    >
      <QueuedMessagesLoadingStatus
        expanded={props.expanded}
        queuedMessageCount={count}
      />
    </QueuedMessagesCardFrame>
  );
}

function QueuedMessagesListFailure({
  retry,
  ...props
}: QueuedMessagesListProps & { retry: () => void }) {
  return (
    <QueuedMessagesCardFrame
      attached={isAttachedToComposer(props)}
      expanded={true}
      height={getQueuedMessagesDrawerHeight(props)}
      queuedMessageCount={props.queuedMessages.length}
    >
      <SplitLoadFailure retry={retry} />
    </QueuedMessagesCardFrame>
  );
}

export const LazyQueuedMessagesList = defineSplit<QueuedMessagesListProps>({
  id: "queued-messages-list",
  load: () =>
    import("./QueuedMessagesList").then((module) => module.QueuedMessagesList),
  loading: QueuedMessagesListLoading,
  error: QueuedMessagesListFailure,
  mountWhen: (props): boolean =>
    props.queuedMessages.length > 0 ||
    props.inlineEditor !== undefined ||
    LazyQueuedMessagesList.isLoaded(),
  keepMounted: true,
});

export function QueuedMessagesPendingCard({
  attachedToComposer,
  expanded,
  queuedMessageCount,
}: {
  attachedToComposer: boolean;
  expanded: boolean;
  queuedMessageCount: number;
}) {
  useEffect(() => {
    void LazyQueuedMessagesList.preload();
  }, []);

  return (
    <QueuedMessagesCardFrame
      attached={attachedToComposer}
      expanded={expanded}
      height={
        expanded
          ? getPendingQueuedMessagesDrawerHeight(queuedMessageCount)
          : queuedMessageCount > 1
            ? getQueuedMessagesSummaryHeight(attachedToComposer)
            : QUEUED_MESSAGES_COLLAPSED_HEIGHT
      }
      queuedMessageCount={queuedMessageCount}
    >
      <QueuedMessagesLoadingStatus
        expanded={expanded}
        queuedMessageCount={queuedMessageCount}
      />
    </QueuedMessagesCardFrame>
  );
}
