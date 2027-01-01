import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import {
  describeExplicitWaitDeferral,
  inboxProposal,
  type ExplicitWaitState,
  type InboxActRequest,
  type InboxEntry,
  type InboxWaitKind,
  type InboxWaitView,
} from "@omnyo/domain";
import {
  beginInboxWaitActionTransaction,
  inboxChatWaitsKey,
  inboxThreadWaitVersion,
  invalidateInboxChatWaits,
  rollbackInboxWaitActionTransaction,
  settleInboxWaitActionTransaction,
} from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import { appToast } from "@/components/ui/app-toast";
import { useInboxSnapshot } from "@/hooks/queries/use-inbox-snapshot";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { Notice } from "@omnyo/shared-ui/notice";
import { SectionHeader } from "@omnyo/shared-ui/section-header";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import {
  StatusList,
  StatusRow,
  type StatusTone,
} from "@omnyo/shared-ui/status-row";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { useRegisterComposerStripItem } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerStripButton } from "@/components/promptbox/chrome/ComposerStripRow";
import { ErrorDetail } from "@/components/ui/error-detail";
import { formatErrorForDisplay } from "@/lib/http-error";
import { getThreadRoutePath } from "@/lib/route-paths";
import { formatScheduledTime } from "@/lib/relative-time";
import { sdk } from "@/lib/sdk";
import { useRawThreadMentionResources } from "./ThreadTitleMentions";
import { PromptMentionPill } from "./timeline/ConversationMessageMentions";
import {
  classifyNeedsYouAsk,
  cleanNeedsYouText,
  type NeedsYouAskAction,
} from "./needs-you-ask";

const CHAT_CONDITION_PREFIX = "chat:";

const NO_WAITERS: readonly string[] = [];

const WAIT_KIND_LABEL: Record<InboxWaitKind, string> = {
  chat: "Another chat",
  check: "Scheduled check",
  event: "Event",
  report: "On you",
  date: "Timer",
  "send-later": "Send later",
  join: "Several conditions",
};

export type ThreadInboxNeedsYouAction =
  | NeedsYouAskAction
  | {
      kind: "proposal";
      label: "Review";
      proposal: NonNullable<ReturnType<typeof inboxProposal>>;
    };

export interface ThreadInboxNeedsYou {
  latch: string;
  text: string;
  targetThreadId: string;
  targetProjectId: string;
  action: ThreadInboxNeedsYouAction;
}

type ExplicitWait = NonNullable<ExplicitWaitState["current"]> & {
  threadId: string;
};

export interface ThreadInboxReasonData {
  entry: InboxEntry | undefined;
  showReason: boolean;
  needsYou: ThreadInboxNeedsYou | null;
  actionableWaits: InboxWaitView[];
  explicitWait: ExplicitWait | null;
  waitList:
    | Awaited<ReturnType<typeof sdk.experimental_inbox.waits>>
    | undefined;
  waitOwnerId: string;
  primaryWaitThreadId: string;
  chatWaits: Map<
    string,
    ReturnType<typeof pendingChatWaits>[number]["sources"]
  >;
  resources: ReturnType<typeof useRawThreadMentionResources>;
  refresh: () => void;
}

function pendingChatWaits(waits: readonly InboxWaitView[]) {
  return waits.flatMap((wait) => {
    if (wait.status !== "live" && wait.status !== "evaluating") return [];

    const sources = wait.conditions.flatMap(({ key, kind, label, met }) => {
      if (met || kind !== "chat" || !key.startsWith(CHAT_CONDITION_PREFIX))
        return [];

      const threadId = key.slice(CHAT_CONDITION_PREFIX.length);

      return threadId ? [{ threadId, label }] : [];
    });

    return sources.length > 0 ? [{ id: wait.id, sources }] : [];
  });
}

function unmetWatchedLabels(wait: InboxWaitView): string[] {
  return wait.conditions.flatMap(({ kind, label, met }) =>
    !met && kind === "event" && label !== wait.forText ? [label] : [],
  );
}

function WaitTime({ at, now }: { at: number; now: number }) {
  return (
    <time
      dateTime={new Date(at).toISOString()}
      title={new Date(at).toLocaleString()}
    >
      {formatScheduledTime({ timestamp: at, now }).replace(
        /^Tomorrow/u,
        "tomorrow",
      )}
    </time>
  );
}

function WaitSources({
  sources,
  resources,
}: {
  sources: ReturnType<typeof pendingChatWaits>[number]["sources"];
  resources: ReturnType<typeof useRawThreadMentionResources>;
}) {
  return sources.map(({ threadId, label }, index) => {
    const resource = resources.get(threadId);

    return (
      <Fragment key={threadId}>
        {index > 0 ? ", " : null}
        {resource?.kind === "thread" && resource.projectId !== undefined ? (
          <RouteAnchor
            className="font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
            href={getThreadRoutePath({
              projectId: resource.projectId,
              threadId,
            })}
          >
            {label}
          </RouteAnchor>
        ) : (
          <span className="font-medium text-foreground">{label}</span>
        )}
      </Fragment>
    );
  });
}

function waitTone(wait: InboxWaitView): StatusTone {
  if (wait.status === "evaluating") return "active";

  return wait.kind === "report" ? "warning" : "pending";
}

function waitStatusLabel(wait: InboxWaitView): string {
  return wait.status === "evaluating"
    ? "Checking now"
    : WAIT_KIND_LABEL[wait.kind];
}

function deadlineLabel(kind: InboxWaitKind): string {
  if (kind === "date") return "Ends";

  if (kind === "send-later") return "Sends";

  return "Deadline";
}

function checkTiming(checkAt: number, now: number): ReactNode {
  return (
    <>
      {checkAt <= now ? "Check was due" : "Checks again"}{" "}
      <WaitTime at={checkAt} now={now} />
    </>
  );
}

function returnTiming(returnAt: number, now: number): ReactNode {
  return (
    <>
      Back in your inbox by <WaitTime at={returnAt} now={now} />
    </>
  );
}

function waitTiming({
  wait,
  nextCheckAt,
  returnAt,
  now,
}: {
  wait: InboxWaitView;
  nextCheckAt: number | null;
  returnAt: number | null;
  now: number;
}): ReactNode[] {
  const timing: ReactNode[] = [];

  if (nextCheckAt !== null && wait.status !== "evaluating")
    timing.push(checkTiming(nextCheckAt, now));

  if (wait.deadline !== null) {
    timing.push(
      <span
        title={
          wait.kind === "date" || wait.kind === "send-later"
            ? undefined
            : "If it hasn’t happened by then, this chat stops waiting and comes back to your inbox."
        }
      >
        {deadlineLabel(wait.kind)} <WaitTime at={wait.deadline} now={now} />
      </span>,
    );
  } else if (returnAt !== null) {
    timing.push(returnTiming(returnAt, now));
  }

  if (wait.checkCount > 0) {
    timing.push(
      `Checked ${wait.checkCount} ${wait.checkCount === 1 ? "time" : "times"}`,
    );
  }

  return timing;
}

function TimingLine({ items }: { items: readonly ReactNode[] }) {
  return items.map((item, index) => (
    <Fragment key={index}>
      {index === 0 ? null : <span aria-hidden="true"> · </span>}
      {item}
    </Fragment>
  ));
}

function DeliverReason({
  text,
  waiterIds,
}: {
  text: string;
  waiterIds: readonly string[];
}) {
  const resources = useRawThreadMentionResources(waiterIds);

  const waiters = waiterIds.flatMap((id) => {
    const resource = resources.get(id);

    return resource?.kind === "thread" ? [resource] : [];
  });

  if (waiters.length === 0 || waiters.length !== waiterIds.length)
    return <p className="inline text-muted-foreground">{text}</p>;

  return (
    <p className="inline text-muted-foreground">
      {waiters.map((resource, index) => (
        <Fragment key={resource.threadId}>
          {index > 0 ? " " : null}
          <PromptMentionPill
            resource={resource}
            serializedText={`@thread:${resource.threadId}`}
          />
        </Fragment>
      ))}{" "}
      {waiters.length === 1 ? "is" : "are"} waiting on this chat
    </p>
  );
}

function isActionableWait(wait: InboxWaitView) {
  return wait.status === "live" || wait.status === "evaluating";
}

type WaitAction = Extract<
  InboxActRequest,
  { action: "happened" | "cancel-wait" }
>;

export function useThreadInboxReasonData(
  threadId: string,
  _parentThreadId: string | null,
): ThreadInboxReasonData {
  const { snapshot, refresh } = useInboxSnapshot();

  const threadWaitVersion = useMemo(
    () => inboxThreadWaitVersion(snapshot, threadId),
    [snapshot, threadId],
  );

  const { data: waitList } = useQuery({
    queryKey: [...inboxChatWaitsKey(threadId), threadWaitVersion],
    queryFn: ({ signal }) => sdk.experimental_inbox.waits({ threadId, signal }),
    enabled: snapshot !== null,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    placeholderData: (previous, query) =>
      query?.queryKey[2] === threadId ? previous : undefined,
  });

  const entry =
    snapshot === null
      ? undefined
      : [
          ...snapshot.inbox,
          ...snapshot.running,
          ...snapshot.waiting,
          ...snapshot.shelf,
        ].find(
          (candidate) =>
            candidate.threadId === threadId ||
            candidate.runs?.some((member) => member.threadId === threadId) ||
            candidate.incident?.members.some(
              (member) => member.threadId === threadId,
            ),
        );

  const primaryWaitThreadId = threadId;

  const direct = waitList?.explicit?.current;

  const explicitWait =
    direct && direct.phase !== "yielding" ? { ...direct, threadId } : null;

  const waitRecords = useMemo(
    () => [
      ...new Map(
        (waitList?.waits ?? []).map((wait) => [wait.id, wait]),
      ).values(),
    ],
    [waitList?.waits],
  );

  const chatWaits = useMemo(
    () =>
      new Map(
        pendingChatWaits(waitRecords).map(({ id, sources }) => [id, sources]),
      ),
    [waitRecords],
  );

  const isSelfThreadFailure =
    entry !== undefined &&
    entry.threadId === threadId &&
    ((entry.reason.kind === "failure" && entry.reason.threadId === threadId) ||
      (entry.incident !== null &&
        entry.incident.members.every(
          (member) => member.threadId === threadId,
        )));

  const showReason =
    entry !== undefined &&
    !isSelfThreadFailure &&
    (entry.state === "needs-you" || entry.state === "waiting") &&
    !(
      entry.reason.kind === "decision" &&
      entry.card?.primary.kind === "accept-proposal" &&
      entry.card.primary.proposalKind === "archive"
    ) &&
    !(entry.threadId === threadId && entry.waiting?.retry != null) &&
    entry.reason.kind !== "question" &&
    !(
      entry.reason.kind === "recap" && entry.reason.threadId !== entry.threadId
    );

  const needsYou: ThreadInboxNeedsYou | null = useMemo(() => {
    if (!showReason || entry?.state !== "needs-you") return null;

    const text = cleanNeedsYouText(entry.reason.text) || entry.reason.text;
    const proposal = inboxProposal(entry);

    const action: ThreadInboxNeedsYouAction = proposal
      ? { kind: "proposal", label: "Review", proposal }
      : entry.reason.kind === "ask"
        ? classifyNeedsYouAsk(entry.reason.text)
        : { kind: "reply", label: "Reply" };

    return {
      latch: entry.latch,
      text,
      targetThreadId: entry.reason.threadId,
      targetProjectId: entry.projectId,
      action,
    };
  }, [entry, showReason]);

  const sourceIds = useMemo(
    () => [
      ...new Set(
        [...chatWaits.values()].flatMap((sources) =>
          sources.map((source) => source.threadId),
        ),
      ),
    ],
    [chatWaits],
  );

  const resources = useRawThreadMentionResources(sourceIds);

  const waitOwnerId = threadId;

  const actionableWaits = waitRecords.filter(isActionableWait);

  return {
    entry,
    showReason,
    needsYou,
    actionableWaits,
    explicitWait,
    waitList,
    waitOwnerId,
    primaryWaitThreadId,
    chatWaits,
    resources,
    refresh,
  };
}

function NeedsYouLip({
  expandedByDefault = false,
  needsYou,
  layout,
  placement = "standalone",
  role,
  sending,
  onPrimarySend,
  onEditExactReply,
  onFocusComposer,
  onOpenDecision,
  onDismiss,
}: {
  expandedByDefault?: boolean;
  needsYou: ThreadInboxNeedsYou;
  layout: "attached" | "standalone";
  placement?: "standalone" | "strip" | "drawer";
  role?: "status";
  sending: boolean;
  onPrimarySend?: (exactReply: string) => void;
  onEditExactReply?: (exactReply: string) => void;
  onFocusComposer?: () => void;
  onOpenDecision?: () => void;
  onDismiss: () => void;
}) {
  const [expandedKey, setExpandedKey] = useState<string | null>(
    expandedByDefault ? `${needsYou.latch}:${needsYou.text}` : null,
  );

  const expandKey = `${needsYou.latch}:${needsYou.text}`;
  const expanded = expandedKey === expandKey;
  const { action } = needsYou;

  return (
    <div
      data-needs-you-lip=""
      data-needs-you-layout={layout}
      role={role}
      className={cn(
        "flex min-w-0 items-center gap-2",
        placement === "strip"
          ? "h-full min-h-9 flex-1 px-3 py-1 max-md:min-h-10"
          : placement === "drawer"
            ? "min-h-7 flex-1 p-0"
            : "min-h-8 py-1.5 pl-3 pr-1.5",
      )}
    >
      <StatusDot tone="warning" />
      <button
        type="button"
        title={needsYou.text}
        aria-expanded={expanded}
        onClick={() => setExpandedKey(expanded ? null : expandKey)}
        className={cn(
          "min-w-0 flex-1 cursor-pointer rounded-sm text-left text-xs leading-5 font-medium text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          expanded ? "whitespace-normal break-words" : "truncate",
        )}
      >
        {needsYou.text}
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {(action.kind === "approve" || action.kind === "manual") &&
        onPrimarySend ? (
          <>
            <button
              type="button"
              disabled={sending}
              title={`Send: "${action.exactReply}"`}
              onClick={() => onPrimarySend(action.exactReply)}
              className={cn(
                "inline-flex h-5 cursor-pointer items-center gap-1 rounded-md bg-attention px-1.5 text-caption font-medium text-(--material-on-attention) pointer-coarse:h-9 pointer-coarse:px-3 hover:brightness-105 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60",
                CONTROL_PRESS_TRANSITION,
                CONTROL_PRESS_FEEDBACK,
              )}
            >
              {action.label}
            </button>
            {onEditExactReply ? (
              <Button
                type="button"
                variant="soft"
                size="xs"
                disabled={sending}
                onClick={() => onEditExactReply(action.exactReply)}
              >
                Edit
              </Button>
            ) : null}
          </>
        ) : action.kind === "reply" && onFocusComposer ? (
          <Button
            type="button"
            variant="soft"
            size="xs"
            onClick={onFocusComposer}
          >
            {action.label}
          </Button>
        ) : null}
        {onOpenDecision ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={
              action.kind === "proposal"
                ? "Review approval"
                : "Open decision screen"
            }
            disabled={sending}
            className="text-muted-foreground hover:text-foreground"
            onClick={onOpenDecision}
          >
            <Icon name="Maximize2" className="size-3" aria-hidden="true" />
            {action.kind === "proposal" ? (
              "Review"
            ) : (
              <span
                className={
                  placement === "strip"
                    ? "@max-[28rem]/composer-strip:sr-only"
                    : undefined
                }
              >
                Decision
              </span>
            )}
          </Button>
        ) : null}
        {action.kind !== "proposal" && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            disabled={sending}
            className="text-muted-foreground hover:text-foreground"
            onClick={onDismiss}
          >
            <Icon name="X" aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}

function reportWaitError(error: unknown) {
  appToast.error(
    "Couldn’t update this wait",
    error instanceof Error ? { description: error.message } : undefined,
  );
}

function waitError(error: unknown, happened = false) {
  return (
    <span role="alert">
      <span className="block">
        {happened
          ? "Couldn’t mark this wait as happened."
          : "Couldn’t cancel this wait."}
      </span>
      <ErrorDetail
        className="mt-1"
        text={formatErrorForDisplay(error, "The server rejected the update")}
      />
    </span>
  );
}

function explicitWaitDeferral(wait: ExplicitWait): string | null {
  if (wait.cancelled || wait.phase === "uncertain" || !wait.waitingOn) {
    return null;
  }

  return describeExplicitWaitDeferral(wait.waitingOn);
}

function explicitWaitLabel(wait: ExplicitWait) {
  if (wait.cancelled) return "Cancelled · delivery unconfirmed";

  if (wait.phase === "uncertain") return "Resume unconfirmed";

  if (explicitWaitDeferral(wait) !== null) return "Resume delayed";

  if (wait.phase === "claimed") return "Resuming";

  return "Resumes automatically";
}

function ExplicitWaitRow({
  wait,
  now,
  refresh,
}: {
  wait: ExplicitWait;
  now: number;
  refresh: () => Promise<void[]>;
}) {
  const { threadId, waitId, generation, phase, nextStep } = wait;
  const deferral = explicitWaitDeferral(wait);

  const cancel = useMutation({
    meta: { showErrorToast: false },
    mutationFn: () =>
      sdk.experimental_inbox.explicitCancel({ threadId, waitId, generation }),
    onError: reportWaitError,
    onSettled: refresh,
  });

  return (
    <StatusRow
      tone={phase === "uncertain" ? "warning" : "pending"}
      title={
        <span
          className="line-clamp-2 block whitespace-normal break-words"
          title={nextStep}
        >
          {nextStep}
        </span>
      }
      status={`${wait.met} of ${wait.total} received`}
      detail={
        <>
          {deferral ?? explicitWaitLabel(wait)}
          {" · "}Deadline <WaitTime at={wait.deadline} now={now} />
        </>
      }
      error={cancel.isError ? waitError(cancel.error) : undefined}
      actions={
        wait.cancelled ? undefined : (
          <Button
            type="button"
            variant="soft"
            size="xs"
            aria-label={`Cancel wait: ${nextStep}`}
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            Cancel
          </Button>
        )
      }
    />
  );
}

export interface ThreadInboxReasonProps {
  expandNeedsYou?: boolean;
  threadId: string;
  parentThreadId: string | null;
  section?: "all" | "needs-you" | "waiting";
  layout?: "attached" | "standalone";
  dismissed?: boolean;
  onDismiss?: () => void;
  onSendExactReply?: (exactReply: string) => Promise<void>;
  onEditExactReply?: (exactReply: string) => void;
  onFocusComposer?: () => void;
  onOpenDecision?: () => void;
}

export function ThreadInboxReason({
  expandNeedsYou = false,
  threadId,
  parentThreadId,
  section = "all",
  layout = "standalone",
  dismissed,
  onDismiss,
  onSendExactReply,
  onEditExactReply,
  onFocusComposer,
  onOpenDecision,
}: ThreadInboxReasonProps) {
  const queryClient = useQueryClient();

  const {
    entry,
    showReason,
    needsYou,
    actionableWaits,
    explicitWait,
    waitList,
    waitOwnerId,
    primaryWaitThreadId,
    chatWaits,
    resources,
    refresh,
  } = useThreadInboxReasonData(threadId, parentThreadId);

  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const sendingRef = useRef(false);

  const needsYouKey =
    needsYou === null ? null : `${threadId}:${needsYou.latch}`;

  const isDismissed =
    dismissed ?? (needsYouKey !== null && dismissedKey === needsYouKey);

  const sending = needsYouKey !== null && sendingKey === needsYouKey;

  const refreshWaits = () => {
    refresh();

    return invalidateInboxChatWaits(queryClient, [
      threadId,
      primaryWaitThreadId,
    ]);
  };

  const waitAction = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (request: WaitAction) =>
      sdk.experimental_inbox.act({ request }),
    onMutate: (request) =>
      beginInboxWaitActionTransaction(queryClient, {
        threadIds: [threadId, primaryWaitThreadId],
        request,
      }),
    onError: (error, _request, transaction) => {
      rollbackInboxWaitActionTransaction(queryClient, transaction);
      reportWaitError(error);
    },
    onSuccess: (_result, _request, transaction) => {
      settleInboxWaitActionTransaction(transaction);
    },
    onSettled: refreshWaits,
  });

  const handleDismiss = () => {
    if (onDismiss) {
      onDismiss();
    } else if (needsYouKey !== null) {
      setDismissedKey(needsYouKey);
    }
  };

  const handlePrimarySend = async (exactReply: string) => {
    if (onSendExactReply === undefined || needsYouKey === null) return;

    if (sendingRef.current) return;
    sendingRef.current = true;
    setSendingKey(needsYouKey);

    try {
      await onSendExactReply(exactReply);
      handleDismiss();
    } catch (error) {
      appToast.error(
        "Couldn’t send reply",
        error instanceof Error ? { description: error.message } : undefined,
      );
    } finally {
      sendingRef.current = false;
      setSendingKey(null);
    }
  };

  const showLip = section !== "waiting" && needsYou !== null && !isDismissed;

  const delegated = Boolean(entry?.running?.agents?.length);
  const waitCount = actionableWaits.length + (explicitWait ? 1 : 0);

  const hasLinkedPrimary =
    (explicitWait !== null && explicitWait.waitId === entry?.waiting?.waitId) ||
    actionableWaits.some((wait) => wait.id === entry?.waiting?.waitId);

  const hasLinkedReason =
    entry?.state === "waiting" &&
    ((entry.reason.kind === "wait" && hasLinkedPrimary) ||
      actionableWaits.some((wait) => wait.forText === entry.reason.text));

  const showWaitingHeadline =
    showReason && entry?.state === "waiting" && !hasLinkedReason;

  const now = Date.now();

  const primaryWaiting =
    showReason && entry?.state === "waiting" && !hasLinkedPrimary
      ? (entry.waiting ?? null)
      : null;

  const primaryTiming: ReactNode[] = [];

  if (primaryWaiting?.checkAt != null)
    primaryTiming.push(checkTiming(primaryWaiting.checkAt, now));

  if (primaryWaiting?.returnAt != null)
    primaryTiming.push(returnTiming(primaryWaiting.returnAt, now));

  const hasWaitingContent =
    showWaitingHeadline ||
    Boolean(primaryWaiting?.behind) ||
    primaryTiming.length > 0 ||
    waitCount > 0;

  const waitingReason = showWaitingHeadline ? (entry?.reason ?? null) : null;

  const primaryDetail =
    primaryWaiting?.behind || primaryTiming.length > 0 ? (
      <>
        {primaryWaiting?.behind ? (
          <span>Waiting for {primaryWaiting.behind}</span>
        ) : null}
        {primaryWaiting?.behind && primaryTiming.length > 0 ? (
          <span aria-hidden="true"> · </span>
        ) : null}
        {primaryTiming.length > 0 ? (
          <span className="text-subtle-foreground">
            <TimingLine items={primaryTiming} />
          </span>
        ) : null}
      </>
    ) : null;

  const renderNeedsYouLip = (placement: "standalone" | "strip" | "drawer") =>
    showLip && needsYou !== null ? (
      <NeedsYouLip
        expandedByDefault={expandNeedsYou}
        needsYou={needsYou}
        layout={layout}
        placement={placement}
        role={section === "needs-you" ? "status" : undefined}
        sending={sending}
        onPrimarySend={onSendExactReply ? handlePrimarySend : undefined}
        onEditExactReply={onEditExactReply}
        onFocusComposer={onFocusComposer}
        onOpenDecision={onOpenDecision}
        onDismiss={handleDismiss}
      />
    ) : null;

  const needsYouNode = renderNeedsYouLip("standalone");

  const waitingBodyNode = hasWaitingContent ? (
    <div className="space-y-1.5" role="status">
      {waitingReason !== null || primaryDetail !== null ? (
        <Notice
          tone="neutral"
          icon="Clock"
          variant="bare"
          heading={
            waitingReason !== null && waitingReason.kind !== "deliver"
              ? "Waiting:"
              : undefined
          }
          meta={waitingReason === null ? undefined : primaryDetail}
        >
          {waitingReason === null ? (
            <span className="text-muted-foreground">{primaryDetail}</span>
          ) : waitingReason.kind === "deliver" ? (
            <DeliverReason
              text={waitingReason.text}
              waiterIds={
                waitingReason.threadId === threadId
                  ? (waitList?.waitingChatIds ?? NO_WAITERS)
                  : NO_WAITERS
              }
            />
          ) : (
            waitingReason.text
          )}
        </Notice>
      ) : null}
      {waitCount > 0 ? (
        <div>
          <SectionHeader
            title={delegated ? "Dependencies" : "Waiting on"}
            count={waitCount}
            countLabel={
              waitCount === 1 ? "1 open wait" : `${waitCount} open waits`
            }
            className="border-b border-border-seam px-1 pb-1"
          />
          <StatusList label="What this chat is waiting on" variant="plain">
            {explicitWait ? (
              <ExplicitWaitRow
                key={`${explicitWait.threadId}:${explicitWait.waitId}:${explicitWait.generation}`}
                wait={explicitWait}
                now={now}
                refresh={refreshWaits}
              />
            ) : null}
            {actionableWaits.map((wait) => {
              const linkedPrimary = wait.id === entry?.waiting?.waitId;
              const sources = chatWaits.get(wait.id) ?? [];

              const nextCheckAt =
                wait.nextCheckAt ??
                (linkedPrimary ? (entry?.waiting?.checkAt ?? null) : null);

              const returnAt = linkedPrimary
                ? (entry?.waiting?.returnAt ?? null)
                : null;

              const singleSourceTitle =
                sources.length === 1 && sources[0]?.label === wait.forText;

              const reportable =
                wait.kind === "report" && wait.status === "live";

              const failed =
                waitAction.isError && waitAction.variables?.waitId === wait.id;

              const watching = unmetWatchedLabels(wait);

              const timing = waitTiming({ wait, nextCheckAt, returnAt, now });

              const detailParts: ReactNode[] = [];

              if (sources.length > 0 && !singleSourceTitle) {
                detailParts.push(
                  <span key="sources">
                    {delegated ? "Linked chat" : "Waiting on"}{" "}
                    <WaitSources sources={sources} resources={resources} />
                  </span>,
                );
              }

              if (watching.length > 0) {
                detailParts.push(
                  <span key="watching">
                    Watching for {watching.join(", ")}
                  </span>,
                );
              }

              if (timing.length > 0) {
                detailParts.push(
                  <span key="timing" className="text-subtle-foreground">
                    <TimingLine items={timing} />
                  </span>,
                );
              }

              return (
                <StatusRow
                  key={wait.id}
                  tone={waitTone(wait)}
                  title={
                    singleSourceTitle ? (
                      <span className="block whitespace-normal break-words">
                        <WaitSources sources={sources} resources={resources} />
                      </span>
                    ) : (
                      <span
                        className="line-clamp-2 block whitespace-normal break-words"
                        title={wait.forText}
                      >
                        {wait.forText}
                      </span>
                    )
                  }
                  status={waitStatusLabel(wait)}
                  detail={
                    detailParts.length === 0 ? undefined : (
                      <span className="flex flex-col">{detailParts}</span>
                    )
                  }
                  error={
                    failed
                      ? waitError(
                          waitAction.error,
                          waitAction.variables?.action === "happened",
                        )
                      : undefined
                  }
                  actions={
                    <>
                      {reportable ? (
                        <Button
                          type="button"
                          variant="soft"
                          size="xs"
                          aria-label={`It happened: ${wait.forText}`}
                          onClick={() =>
                            waitAction.mutate({
                              action: "happened",
                              threadId: waitOwnerId,
                              waitId: wait.id,
                              note: null,
                            })
                          }
                        >
                          It happened
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant={reportable ? "ghost" : "soft"}
                        size="xs"
                        aria-label={`Cancel wait: ${wait.forText}`}
                        onClick={() =>
                          waitAction.mutate({
                            action: "cancel-wait",
                            threadId: waitOwnerId,
                            waitId: wait.id,
                          })
                        }
                      >
                        Cancel
                      </Button>
                    </>
                  }
                />
              );
            })}
          </StatusList>
        </div>
      ) : null}
    </div>
  ) : null;

  const needsYouRegistered = useRegisterComposerStripItem(
    section === "needs-you" && showLip && needsYou !== null
      ? {
          id: "needs-you",
          category: "action",
          priority: 20,
          drawerGroup: "notices",
          tone: "warning",
          version: `${needsYou.latch}:${needsYou.text}:${sending}`,
          renderStrip: () => renderNeedsYouLip("strip"),
          renderDrawerSection: () => renderNeedsYouLip("drawer"),
        }
      : null,
  );

  function waitStripLabel() {
    if (delegated) return "Dependencies";

    if (waitCount === 0) return "Waiting";

    if (waitCount > 1) return `Waiting on ${waitCount} items`;

    if (waitingReason !== null) return "Waiting on 1 item";

    if (explicitWait) return explicitWaitLabel(explicitWait);

    const [wait] = actionableWaits;

    if (wait?.kind === "report") return "Waiting on you";

    if (hasLinkedReason && wait?.status === "live") {
      if (
        wait.kind === "check" &&
        wait.nextCheckAt !== null &&
        (wait.deadline === null || wait.nextCheckAt < wait.deadline)
      )
        return "Checks automatically";

      if (wait.kind === "chat" || wait.kind === "event" || wait.kind === "join")
        return "Resumes automatically";
    }

    return "Waiting on 1 item";
  }

  const waitLabel = waitStripLabel();

  const waitingRegistered = useRegisterComposerStripItem(
    section === "waiting" && hasWaitingContent
      ? {
          id: "inbox-waits",
          category: "wait",
          priority: 40,
          drawerGroup: "waits",
          tone: "neutral",
          badgeCount: Math.max(1, waitCount),
          version: `${waitLabel}:${waitCount}:${waitingReason?.text ?? ""}:${actionableWaits.map((wait) => `${wait.id}:${wait.status}`).join("|")}:${JSON.stringify(explicitWait)}:${waitAction.isError}:${waitAction.variables?.waitId ?? ""}:${waitAction.variables?.action ?? ""}`,
          renderStrip: ({ drawerOpen, toggleDrawer }) => (
            <ComposerStripButton
              drawerOpen={drawerOpen}
              onClick={() => toggleDrawer("waits")}
              className="text-muted-foreground"
            >
              <Icon
                name="Clock"
                className="size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">
                <span className="font-medium text-foreground">{waitLabel}</span>
                {waitingReason !== null
                  ? ` · ${waitingReason.text}`
                  : explicitWait !== null
                    ? ` · ${explicitWaitDeferral(explicitWait) ?? explicitWait.nextStep}`
                    : actionableWaits[0]
                      ? ` · ${actionableWaits[0].forText}`
                      : null}
              </span>
            </ComposerStripButton>
          ),
          renderDrawerSection: () => waitingBodyNode,
        }
      : null,
  );

  if (section === "needs-you") {
    if (!showLip || needsYou === null || needsYouRegistered) return null;

    return needsYouNode;
  }

  if (section === "waiting" && waitingRegistered) {
    return null;
  }

  if (!showLip && !hasWaitingContent) return null;

  return (
    <div className="space-y-1.5" role="status">
      {needsYouNode}
      {waitingReason !== null || primaryDetail !== null ? (
        <Notice
          tone="neutral"
          icon="Clock"
          heading={
            waitingReason !== null && waitingReason.kind !== "deliver"
              ? "Waiting:"
              : undefined
          }
          meta={waitingReason === null ? undefined : primaryDetail}
        >
          {waitingReason === null ? (
            <span className="text-muted-foreground">{primaryDetail}</span>
          ) : waitingReason.kind === "deliver" ? (
            <DeliverReason
              text={waitingReason.text}
              waiterIds={
                waitingReason.threadId === threadId
                  ? (waitList?.waitingChatIds ?? NO_WAITERS)
                  : NO_WAITERS
              }
            />
          ) : (
            waitingReason.text
          )}
        </Notice>
      ) : null}
      {waitCount > 0 ? (
        <PromptStackCard className="overflow-hidden">
          <SectionHeader
            title={delegated ? "Dependencies" : "Waiting on"}
            count={waitCount}
            countLabel={
              waitCount === 1 ? "1 open wait" : `${waitCount} open waits`
            }
            className="border-b border-border-seam px-3"
          />
          <StatusList label="What this chat is waiting on" variant="plain">
            {explicitWait ? (
              <ExplicitWaitRow
                key={`${explicitWait.threadId}:${explicitWait.waitId}:${explicitWait.generation}`}
                wait={explicitWait}
                now={now}
                refresh={refreshWaits}
              />
            ) : null}
            {actionableWaits.map((wait) => {
              const linkedPrimary = wait.id === entry?.waiting?.waitId;
              const sources = chatWaits.get(wait.id) ?? [];

              const nextCheckAt =
                wait.nextCheckAt ??
                (linkedPrimary ? (entry?.waiting?.checkAt ?? null) : null);

              const returnAt = linkedPrimary
                ? (entry?.waiting?.returnAt ?? null)
                : null;

              const singleSourceTitle =
                sources.length === 1 && sources[0]?.label === wait.forText;

              const reportable =
                wait.kind === "report" && wait.status === "live";

              const failed =
                waitAction.isError && waitAction.variables?.waitId === wait.id;

              const watching = unmetWatchedLabels(wait);

              const timing = waitTiming({ wait, nextCheckAt, returnAt, now });

              const detailParts: ReactNode[] = [];

              if (sources.length > 0 && !singleSourceTitle) {
                detailParts.push(
                  <span key="sources">
                    {delegated ? "Linked chat" : "Waiting on"}{" "}
                    <WaitSources sources={sources} resources={resources} />
                  </span>,
                );
              }

              if (watching.length > 0) {
                detailParts.push(
                  <span key="watching">
                    Watching for {watching.join(", ")}
                  </span>,
                );
              }

              if (timing.length > 0) {
                detailParts.push(
                  <span key="timing" className="text-subtle-foreground">
                    <TimingLine items={timing} />
                  </span>,
                );
              }

              return (
                <StatusRow
                  key={wait.id}
                  tone={waitTone(wait)}
                  title={
                    singleSourceTitle ? (
                      <span className="block whitespace-normal break-words">
                        <WaitSources sources={sources} resources={resources} />
                      </span>
                    ) : (
                      <span
                        className="line-clamp-2 block whitespace-normal break-words"
                        title={wait.forText}
                      >
                        {wait.forText}
                      </span>
                    )
                  }
                  status={waitStatusLabel(wait)}
                  detail={
                    detailParts.length === 0 ? undefined : (
                      <span className="flex flex-col">{detailParts}</span>
                    )
                  }
                  error={
                    failed
                      ? waitError(
                          waitAction.error,
                          waitAction.variables?.action === "happened",
                        )
                      : undefined
                  }
                  actions={
                    <>
                      {reportable ? (
                        <Button
                          type="button"
                          variant="soft"
                          size="xs"
                          aria-label={`It happened: ${wait.forText}`}
                          onClick={() =>
                            waitAction.mutate({
                              action: "happened",
                              threadId: waitOwnerId,
                              waitId: wait.id,
                              note: null,
                            })
                          }
                        >
                          It happened
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant={reportable ? "ghost" : "soft"}
                        size="xs"
                        aria-label={`Cancel wait: ${wait.forText}`}
                        onClick={() =>
                          waitAction.mutate({
                            action: "cancel-wait",
                            threadId: waitOwnerId,
                            waitId: wait.id,
                          })
                        }
                      >
                        Cancel
                      </Button>
                    </>
                  }
                />
              );
            })}
          </StatusList>
        </PromptStackCard>
      ) : null}
    </div>
  );
}
