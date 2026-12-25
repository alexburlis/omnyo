import { useState } from "react";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import {
  useRegisterComposerError,
  useRegisterComposerStripItem,
} from "@/components/promptbox/chrome/composer-chrome-registry";
import { Icon } from "@omnyo/shared-ui/icon";
import { QuestionForm } from "@/components/ui/question-form";
import type { ThreadCallback, ThreadQuestion } from "@omnyo/domain";
import { ErrorDetail } from "@/components/ui/error-detail";
import { formatErrorForDisplay } from "@/lib/http-error";
import { sdk } from "@/lib/sdk";
import { formatRelativeTime } from "@/lib/relative-time";
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { useThreadAttention } from "@/hooks/queries/thread-attention";
import { PendingInteractionShell } from "../pending-interactions/PendingInteractionShell";
import {
  RouteAnchor,
  useActivatedRouteNavigate,
} from "@/components/ui/app-route-anchor";
import { getThreadRoutePath } from "@/lib/route-paths";
import { useSidebarNavigationThreadSelection } from "@/hooks/queries/sidebar-navigation-query";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { useDecisionViewPresentation } from "@/components/thread/decision-view/decision-view-store";
import { DecisionDrawerBody } from "@/components/thread/decision-view/DecisionView";
import {
  PendingInteractionStopButton,
  ThreadWaitingStatus,
} from "@/components/thread/decision-view/ThreadWaitingStatus";
import { nativeDecisionRequest } from "@/components/thread/decision-view/useThreadDecisionRequest";
import { useNativeQuestionAnswering } from "./native-question-answering";

function NativeAttentionLoadError() {
  const registered = useRegisterComposerError({
    id: "native-attention-error",
    priority: 70,
    tone: "error",
    heading: "Attention unavailable",
    renderPrimary: () => (
      <div
        role="alert"
        className="flex items-center gap-1.5 text-xs text-destructive-text"
      >
        <Icon
          name="AlertCircle"
          className="size-3.5 shrink-0"
          aria-hidden="true"
        />
        <span>Questions and waiting updates could not be loaded.</span>
      </div>
    ),
    renderCompactRow: () => (
      <div
        role="alert"
        className="flex items-center gap-1.5 text-xs text-destructive-text"
      >
        <Icon
          name="AlertCircle"
          className="size-3.5 shrink-0"
          aria-hidden="true"
        />
        <span>Questions and waiting updates could not be loaded.</span>
      </div>
    ),
  });

  if (registered) return null;

  return (
    <PromptStackCard
      tone="error"
      className="px-3.5 py-2 text-xs text-destructive-text"
    >
      <div role="alert">Questions and waiting updates could not be loaded.</div>
    </PromptStackCard>
  );
}

export function NativeThreadAttention({
  threadId,
  providerName,
  expandable = false,
  onStop,
  stopPending = false,
}: {
  threadId: string;
  providerName?: string;
  expandable?: boolean;
  onStop?: () => void;
  stopPending?: boolean;
}) {
  const snapshot = useThreadAttention();

  if (snapshot.error) return <NativeAttentionLoadError />;

  const questions =
    snapshot.data?.questions.filter(
      (question) => question.threadId === threadId,
    ) ?? [];

  const callback = snapshot.data?.callbacks.find(
    (wait) => wait.threadId === threadId,
  );

  const incoming =
    snapshot.data?.callbacks.filter(
      (wait) => wait.sourceThreadId === threadId,
    ) ?? [];

  if (questions.length === 0 && !callback && incoming.length === 0) {
    return null;
  }

  return (
    <div className="contents">
      {questions.length > 0 ? (
        <NativeQuestionFlow
          key={threadId}
          threadId={threadId}
          questions={questions}
          providerName={providerName}
          expandable={expandable}
          onStop={onStop}
          stopPending={stopPending}
        />
      ) : null}
      {callback ? <NativeCallback callback={callback} /> : null}
      {incoming.length > 0 ? <WaitingChats callbacks={incoming} /> : null}
    </div>
  );
}

function NativeQuestionFlow({
  threadId,
  questions,
  providerName,
  expandable,
  onStop,
  stopPending,
}: {
  threadId: string;
  questions: ThreadQuestion[];
  providerName?: string;
  expandable: boolean;
  onStop?: () => void;
  stopPending: boolean;
}) {
  const [progressTarget, setProgressTarget] = useState<HTMLDivElement | null>(
    null,
  );

  const answering = useNativeQuestionAnswering(threadId, questions);
  const isCompactViewport = useIsCompactViewport();

  const presentation = useDecisionViewPresentation(
    threadId,
    questions.length === 0
      ? null
      : { key: answering.setKey, optional: answering.allOptional },
  );

  if (questions.length === 0) return null;

  if (expandable && presentation.expanded) return null;

  const setKey = answering.setKey;
  const formQuestions = answering.formQuestions;

  const optionalCount = formQuestions.filter(
    (question) => question.optional,
  ).length;

  const count = questions.length;

  const badge =
    optionalCount === count
      ? `${count} optional`
      : optionalCount === 0
        ? `${count} required`
        : `${count} · ${optionalCount} optional`;

  return (
    <PendingInteractionShell
      label="Needs your answer"
      title={formQuestions[0]?.prompt}
      questionForm
      threadId={threadId}
      headerBadge={
        <span className="shrink-0 whitespace-nowrap text-xs font-normal tabular-nums text-subtle-foreground">
          {badge}
        </span>
      }
      headerProgressRef={setProgressTarget}
      expandedByDefault
      errorMessage={answering.error}
      headerActions={
        !answering.allOptional && onStop !== undefined ? (
          <PendingInteractionStopButton
            onStop={onStop}
            stopPending={stopPending}
            labelClassName="@max-[16rem]:sr-only"
          />
        ) : undefined
      }
      testId="native-question-banner"
      interactionKey={setKey}
      status={
        !answering.allOptional && providerName !== undefined ? (
          <ThreadWaitingStatus
            providerName={providerName}
            since={answering.askedAt}
          />
        ) : undefined
      }
      onExpand={
        expandable && answering.allOptional && presentation.hosted
          ? presentation.expand
          : undefined
      }
    >
      {() =>
        isCompactViewport ? (
          <DecisionDrawerBody
            key={setKey}
            request={nativeDecisionRequest(answering)}
            threadId={threadId}
            providerName={providerName}
          />
        ) : (
          <QuestionForm
            key={setKey}
            threadId={threadId}
            draftKey={answering.draftKey}
            progressTarget={progressTarget}
            questions={formQuestions}
            disabled={answering.busy}
            submissionPending={answering.busy}
            cancelDisabled={answering.busy}
            cancelLabel={answering.cancelLabel}
            onSubmit={answering.submit}
            onCancel={answering.cancel}
          />
        )
      }
    </PendingInteractionShell>
  );
}

function NativeCallbackBody({
  callback,
  sourceDetail,
}: {
  callback: ThreadCallback;
  sourceDetail: string | null;
}) {
  return (
    <div
      role="status"
      data-native-callback={callback.threadId}
      className="text-xs text-muted-foreground"
    >
      <span>Waiting for another chat</span>
      {" · "}
      {callback.sourceThreadId === null ? (
        <span>{callback.sourceTitle}</span>
      ) : (
        <AttentionThreadLink
          threadId={callback.sourceThreadId}
          title={callback.sourceTitle}
        />
      )}
      <div>{callback.reason}</div>
      <CallbackAge createdAt={callback.createdAt} />
      {sourceDetail ? <div>{sourceDetail}</div> : null}
    </div>
  );
}

function NativeCallback({ callback }: { callback: ThreadCallback }) {
  const sourceDetail = {
    working: null,
    waiting: null,
    "needs-input": "The source chat is waiting for your answer.",
    idle: "The source chat has stopped working.",
    error: "The source chat has failed.",
    archived: "The source chat is archived.",
    unavailable: "The source chat is unavailable.",
    unverified: "The source chat's progress could not be verified.",
  }[callback.sourceState];

  const registered = useRegisterComposerStripItem({
    id: "native-callback",
    category: "wait",
    priority: 42,
    drawerGroup: "waits",
    tone:
      callback.sourceState === "error" || callback.sourceState === "needs-input"
        ? "warning"
        : "neutral",
    version: `${callback.id}:${callback.sourceState}:${callback.reason}`,
    renderStrip: ({ drawerOpen, toggleDrawer }) => (
      <button
        type="button"
        aria-expanded={drawerOpen}
        onClick={() => toggleDrawer("waits")}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-xs text-muted-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon name="Clock" className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          <span className="font-medium text-foreground">Waiting for chat</span>
          {" · "}
          {callback.sourceTitle}
        </span>
      </button>
    ),
    renderDrawerSection: () => (
      <NativeCallbackBody callback={callback} sourceDetail={sourceDetail} />
    ),
  });

  if (registered) return null;

  return (
    <PromptStackCard className="px-3.5 py-2 text-xs text-muted-foreground">
      <NativeCallbackBody callback={callback} sourceDetail={sourceDetail} />
    </PromptStackCard>
  );
}

function CallbackAge({ createdAt }: { createdAt: number }) {
  const now = useMinuteNow();

  return (
    <time
      dateTime={new Date(createdAt).toISOString()}
      title={new Date(createdAt).toLocaleString()}
    >
      Started {formatRelativeTime({ timestamp: createdAt, now })}
    </time>
  );
}

function WaitingChats({ callbacks }: { callbacks: ThreadCallback[] }) {
  const { data: threads } = useSidebarNavigationThreadSelection(
    (entries) => entries,
  );

  const list = (
    <div className="space-y-1 text-xs text-muted-foreground">
      <div className="font-medium text-foreground">Waiting on this chat</div>
      <ul className="space-y-2">
        {callbacks.map((callback) => {
          const thread = threads?.find(
            (entry) => entry.id === callback.threadId,
          );

          return (
            <li key={callback.id}>
              {thread ? (
                <RouteAnchor
                  className="text-foreground underline decoration-dotted"
                  href={getThreadRoutePath({
                    projectId: thread.projectId,
                    threadId: thread.id,
                  })}
                >
                  {getThreadDisplayTitle(thread)}
                </RouteAnchor>
              ) : (
                <AttentionThreadLink
                  threadId={callback.threadId}
                  title="Open waiting chat"
                />
              )}
              <div>{callback.reason}</div>
              <CallbackAge createdAt={callback.createdAt} />
            </li>
          );
        })}
      </ul>
    </div>
  );

  const registered = useRegisterComposerStripItem({
    id: "waiting-chats",
    category: "wait",
    priority: 43,
    drawerGroup: "waits",
    tone: "neutral",
    badgeCount: callbacks.length,
    version: callbacks
      .map((callback) => `${callback.id}:${callback.reason}`)
      .join("|"),
    renderStrip: ({ drawerOpen, toggleDrawer }) => (
      <button
        type="button"
        aria-expanded={drawerOpen}
        onClick={() => toggleDrawer("waits")}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-xs text-muted-foreground hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon name="Clock" className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          <span className="font-medium text-foreground">
            {callbacks.length === 1
              ? "1 chat waiting on this chat"
              : `${callbacks.length} chats waiting on this chat`}
          </span>
        </span>
      </button>
    ),
    renderDrawerSection: () => list,
  });

  if (registered) return null;

  return (
    <PromptStackCard
      ariaLabel="Waiting on this chat"
      className="space-y-1 px-3.5 py-2 text-xs text-muted-foreground"
    >
      {list}
    </PromptStackCard>
  );
}

function AttentionThreadLink({
  threadId,
  title,
}: {
  threadId: string;
  title: string;
}) {
  const activate = useActivatedRouteNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <button
        type="button"
        disabled={pending}
        className="text-foreground underline decoration-dotted disabled:opacity-50"
        onClick={() => {
          setPending(true);
          setError(null);
          void sdk.threads
            .get({ threadId })
            .then((thread) =>
              activate(
                getThreadRoutePath({
                  projectId: thread.projectId,
                  threadId: thread.id,
                }),
              ),
            )
            .catch((caught: unknown) =>
              setError(
                formatErrorForDisplay(caught, "The server did not respond"),
              ),
            )
            .finally(() => setPending(false));
        }}
      >
        {title}
      </button>
      {error ? (
        <div role="alert" className="mt-1 space-y-1">
          <div>Couldn’t open this chat.</div>
          <ErrorDetail text={error} />
        </div>
      ) : null}
    </>
  );
}
