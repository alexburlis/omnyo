import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type ReactNode,
} from "react";
import { QuestionForm } from "@/components/ui/question-form";
import type { QuestionAnswer } from "@/components/ui/question-form-state";
import { GlassToast } from "@/components/ui/glass-toast";
import { Icon, type IconName } from "@/components/ui/icon";
import {
  CONTROL_HOVER_TRANSITION,
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
} from "@/components/ui/motion";
import {
  experimental_useSidebarThreads,
  ThreadTitle,
  experimental_useAppNavigate,
  useSdk,
  type experimental_PluginBrowserSdk,
  type PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";
import {
  asksNativeQuestion,
  COUNTDOWN_MS,
  countdownElapsed,
  hiddenChatNoticeCount,
  isDrawnChatNotice,
  liveChatNotice,
  nextChatNoticeDeadline,
  quickAnswers,
  SENT_DWELL_MS,
  shownChatNotices,
  stackQuickAnswers,
  type ChatNoticeAction,
  type ChatNoticeHold,
  type ChatNoticeStack,
  type ChatNoticeTone,
  type Countdown,
  type LiveChatNotice,
  type NativeQuestion,
  type ShownChatNotice,
  type ShownChatNoticePhase,
} from "./chat-notice-model.js";
import { openNativeQuestion } from "./native-question.js";
import {
  CHAT_NOTICE_GAP,
  placeChatNotices,
  type ChatNoticeLayout,
  type ChatNoticePlacement,
  type PlacementRect,
} from "./chat-notice-placement.js";

type Send = (action: ChatNoticeAction) => void;

type ContinuationState = Awaited<
  ReturnType<
    experimental_PluginBrowserSdk["threads"]["experimental_continuationState"]
  >
>;

type Remote<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: T }
  | { readonly status: "failed" };

type NoticeContent =
  | { readonly tone: "needs-you"; readonly question: NativeQuestion | null }
  | { readonly tone: "failed"; readonly continuation: ContinuationState };

const DRAW_WAIT_MS = 1_500;

const CARD_WIDTH = 312;

const CHROME_INSET = `calc(var(--omnyo-safe-area-top, env(safe-area-inset-top, 0px)) + var(--omnyo-app-chrome-row-height, 3rem) + ${CHAT_NOTICE_GAP}px)`;

const COMPACT_CHROME_INSET =
  "calc(var(--omnyo-safe-area-top, env(safe-area-inset-top, 0px)) + 8px)";

const TOAST_WIDTH_WITH_INSET = 320 + 16;

const TOAST_CLEARANCE = "--omnyo-chat-notice-bottom";

const COMPACT_MAX_WIDTH = 767;

const RING_LENGTH = 2 * Math.PI * 10;

const CLOCK_MS = 30_000;

const INITIAL_PLACEMENT: ChatNoticePlacement = {
  mode: "overlay",
  left: 0,
  top: 0,
  width: CARD_WIDTH,
  compact: false,
};

const TONES = {
  "needs-you": {
    label: "Needs you",
    tile: "bg-attention/12 text-attention-text",
    icon: "CircleQuestion",
  },
  failed: {
    label: "Failed",
    tile: "bg-destructive/12 text-destructive-text",
    icon: "AlertCircle",
  },
} satisfies Record<
  ChatNoticeTone,
  { label: string; tile: string; icon: IconName }
>;

const ENTER =
  "motion-safe:animate-in fade-in duration-(--motion-duration-base) ease-(--motion-ease-out)";

const MOTION = {
  card: ENTER,
  sending: ENTER,
  sent: "animate-out fade-out [--tw-animation-delay:var(--chat-notice-sent-dwell)] duration-(--motion-duration-base) ease-(--motion-ease-in) fill-mode-forwards",
  leaving:
    "pointer-events-none animate-out fade-out duration-(--motion-duration-base) ease-(--motion-ease-in) fill-mode-forwards",
} satisfies Record<ShownChatNoticePhase["kind"], string>;

const HEADER_CONTROL = `pointer-events-auto relative grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground ${CONTROL_HOVER_TRANSITION} hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`;

const NOTICE_STYLE = {
  "--chat-notice-sent-dwell": `${SENT_DWELL_MS}ms`,
} as CSSProperties;

const CHOICE_BASE = `pointer-events-auto inline-flex min-h-7 max-w-full items-center rounded-lg border text-xs font-semibold leading-snug whitespace-normal [overflow-wrap:anywhere] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${CONTROL_PRESS_TRANSITION} ${CONTROL_PRESS_FEEDBACK}`;

const CHOICE_TONE =
  "border-foreground/14 bg-foreground/4 text-foreground hover:bg-foreground/10";

const PRIMARY_CHOICE_TONE =
  "border-transparent bg-foreground text-background hover:bg-foreground/86";

const COMPACT_CHOICE_LAYOUT = "justify-center px-2.75 py-1.5 text-center";

const STACKED_CHOICE_LAYOUT =
  "w-full shrink-0 justify-start px-3 py-2 text-left";

const PRIMARY_CHOICE = `${CHOICE_BASE} ${PRIMARY_CHOICE_TONE} ${COMPACT_CHOICE_LAYOUT}`;

function quickAnswerClassName(
  recommended: boolean | undefined,
  stacked: boolean,
): string {
  return `${CHOICE_BASE} ${recommended ? PRIMARY_CHOICE_TONE : CHOICE_TONE} ${
    stacked ? STACKED_CHOICE_LAYOUT : COMPACT_CHOICE_LAYOUT
  }`;
}

export function ChatNotices({
  stack,
  send,
  openThreadId,
}: {
  stack: ChatNoticeStack;
  send: Send;
  openThreadId: string | null;
}) {
  const sidebar = experimental_useSidebarThreads();
  const shown = shownChatNotices(stack);
  const placement = useChatNoticePlacement(shown.length > 0, openThreadId);
  const now = useClock(shown.length > 0);
  const region = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const node = region.current;

    if (!node) return;
    const root = node.ownerDocument.documentElement.style;

    const measure = () => {
      const { bottom, height, right } = node.getBoundingClientRect();

      if (
        height > 0 &&
        (window.innerWidth <= COMPACT_MAX_WIDTH ||
          window.innerWidth - right < TOAST_WIDTH_WITH_INSET + CHAT_NOTICE_GAP)
      ) {
        root.setProperty(TOAST_CLEARANCE, `${bottom + CHAT_NOTICE_GAP}px`);
      } else {
        root.removeProperty(TOAST_CLEARANCE);
      }
    };

    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener("resize", measure);
    measure();

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.removeProperty(TOAST_CLEARANCE);
    };
  }, [placement, shown.length]);

  const live =
    sidebar.status === "ready"
      ? new Map<string, LiveChatNotice>(
          stack.entries.map((entry) => [
            entry.notice.threadId,
            liveChatNotice(sidebar, entry.notice.threadId),
          ]),
        )
      : null;

  const lastSyncRef = useRef<{
    live: Map<string, LiveChatNotice> | null;
    openThreadId: string | null;
    mode: ChatNoticePlacement["mode"];
  } | null>(null);

  useLayoutEffect(() => {
    const prev = lastSyncRef.current;

    const sameLive =
      prev !== null &&
      ((prev.live === null && live === null) ||
        (prev.live !== null &&
          live !== null &&
          prev.live.size === live.size &&
          [...live].every(([id, next]) => {
            const prior = prev.live?.get(id);

            return (
              prior !== undefined &&
              prior.status === next.status &&
              prior.displayTitle === next.displayTitle &&
              prior.read === next.read &&
              prior.archived === next.archived &&
              prior.deleted === next.deleted &&
              prior.pendingInteraction === next.pendingInteraction &&
              prior.failed === next.failed
            );
          })));

    if (
      prev !== null &&
      prev.openThreadId === openThreadId &&
      prev.mode === placement.mode &&
      sameLive
    ) {
      return;
    }

    lastSyncRef.current = { live, openThreadId, mode: placement.mode };
    send({
      type: "sync",
      context: {
        live,
        openThreadId,
        mode: placement.mode,
      },
    });
  });

  useEffect(() => {
    const due = nextChatNoticeDeadline(stack);

    if (due === null) return;

    let timer: number;

    const tick = () => {
      const remaining = due - Date.now();

      if (remaining > 0) {
        timer = window.setTimeout(tick, remaining);

        return;
      }

      send({ type: "tick" });
    };

    tick();

    return () => window.clearTimeout(timer);
  }, [stack, send]);

  if (shown.length === 0) return null;

  const top = placement.compact
    ? `max(${placement.top}px, ${COMPACT_CHROME_INSET})`
    : `max(${placement.top}px, ${CHROME_INSET})`;

  const height = `calc(var(--omnyo-shell-height, 100dvh) - ${top} - env(safe-area-inset-bottom) - ${CHAT_NOTICE_GAP}px)`;
  const hidden = hiddenChatNoticeCount(stack);
  const cycleTarget = shown.find((entry) => entry.phase.kind === "card");

  return (
    <section
      ref={region}
      aria-label="Chat notifications"
      aria-live="polite"
      data-chat-notices={placement.mode}
      className="pointer-events-none fixed z-35 flex flex-col gap-2"
      style={{
        left: placement.left,
        top,
        width: placement.width,
        maxHeight:
          placement.mode === "docked" ? height : `min(50dvh, ${height})`,
      }}
    >
      {shown.map((entry) => {
        const thread =
          sidebar.threads.find(({ id }) => id === entry.notice.threadId) ??
          null;

        return (
          <ChatNoticeCard
            key={entry.notice.threadId}
            entry={entry}
            thread={thread}
            projectName={
              sidebar.projects.find(({ id }) => id === thread?.projectId)
                ?.name ?? null
            }
            hidden={entry === cycleTarget ? hidden : 0}
            now={now}
            send={send}
          />
        );
      })}
    </section>
  );
}

function ChatNoticeCard({
  entry,
  thread,
  projectName,
  hidden,
  now,
  send,
}: {
  entry: ShownChatNotice;
  thread: PluginSidebarThread | null;
  projectName: string | null;
  hidden: number;
  now: number;
  send: Send;
}) {
  const navigate = experimental_useAppNavigate();
  const { notice, phase } = entry;
  const drawn = isDrawnChatNotice(entry);

  const [asked, setAsked] = useState(() => ({
    noticeId: notice.id,
    question: asksNativeQuestion(thread),
  }));

  if (asked.noticeId !== notice.id)
    setAsked({ noticeId: notice.id, question: asksNativeQuestion(thread) });

  const content = useThreadRead(
    phase.tone !== "needs-you"
      ? readContinuation
      : asked.question
        ? readOpenQuestion
        : readNoQuestion,
    notice.threadId,
    `${phase.tone}:${notice.id}`,
  );

  const settled = content.status !== "loading";

  useEffect(() => {
    if (drawn) return;

    const draw = () =>
      send({
        type: "hold",
        noticeId: notice.id,
        source: "loading",
        held: false,
      });

    if (settled) {
      draw();

      return;
    }

    const timer = window.setTimeout(draw, DRAW_WAIT_MS);

    return () => window.clearTimeout(timer);
  }, [drawn, settled, notice.id, send]);

  if (!drawn) return null;
  const tone = TONES[phase.tone];
  const countdown = phase.kind === "card" ? phase.countdown : null;
  const loaded = content.status === "ready" ? content.value : null;
  const question = loaded?.tone === "needs-you" ? loaded.question : null;

  const hold = (source: ChatNoticeHold, held: boolean) =>
    send({ type: "hold", noticeId: notice.id, source, held });

  const dismiss = () => send({ type: "dismiss", noticeId: notice.id });

  const open = () => {
    send({ type: "open", noticeId: notice.id });
    navigate.toThread(notice.threadId, { experimental_userInitiated: true });
  };

  return (
    <GlassToast
      as="article"
      aria-label={thread?.displayTitle ?? notice.title}
      onClick={(event) => {
        const { target } = event;

        if (
          phase.kind === "leaving" ||
          event.defaultPrevented ||
          !(target instanceof Element) ||
          !event.currentTarget.contains(target) ||
          target.closest(
            "button, a, input, textarea, select, label, summary, [contenteditable], [role=button], [role=radio], [role=checkbox]",
          )
        )
          return;

        open();
      }}
      onPointerEnter={() => hold("pointer", true)}
      onPointerLeave={() => hold("pointer", false)}
      onFocus={() => hold("focus", true)}
      onBlur={(event) => {
        if (!keepsFocus(event)) hold("focus", false);
      }}
      inert={phase.kind === "leaving"}
      style={NOTICE_STYLE}
      className={`${phase.kind === "leaving" ? "" : "pointer-events-auto"} flex min-h-0 flex-col px-3 py-2.5 ${MOTION[phase.kind]}`}
    >
      <button
        type="button"
        aria-label={`Open chat: ${thread?.displayTitle ?? notice.title}`}
        disabled={phase.kind === "leaving"}
        onClick={open}
        className={`absolute inset-0 cursor-pointer rounded-[inherit] ${CONTROL_HOVER_TRANSITION} hover:bg-foreground/3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
      />
      <div className="pointer-events-none relative -mr-1 flex shrink-0 items-center gap-2">
        <span
          aria-hidden
          className={`grid size-7.5 shrink-0 place-items-center rounded-row inset-ring inset-ring-current/10 ${tone.tile}`}
        >
          <Icon name={tone.icon} className="size-4.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold leading-snug">
            {thread === null ? (
              notice.title
            ) : (
              <ThreadTitle threadId={thread.id} />
            )}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            <span className="font-medium">{tone.label}</span>
            {projectName === null ? null : ` · ${projectName}`}
            {` · ${noticeAge(notice.receivedAt, now)}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {hidden > 0 ? (
            <button
              type="button"
              aria-label={`+${hidden} more waiting`}
              onClick={() => send({ type: "cycle" })}
              className={`${HEADER_CONTROL} w-auto min-w-7 bg-foreground/5 px-1.5 text-xs font-medium tabular-nums`}
            >
              +{hidden}
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Dismiss"
            onClick={dismiss}
            className={HEADER_CONTROL}
          >
            {countdown === null ? null : (
              <CountdownRing countdown={countdown} />
            )}
            <Icon name="X" className="relative size-3.5" aria-hidden />
          </button>
        </div>
      </div>
      <div className="relative min-h-0 cursor-pointer overflow-y-auto overscroll-contain">
        {phase.tone === "needs-you" ? (
          question === null ? (
            <NoticeText>{notice.body}</NoticeText>
          ) : (
            <QuestionBody entry={entry} question={question} send={send} />
          )
        ) : (
          <FailedBody
            entry={entry}
            state={loaded?.tone === "failed" ? loaded.continuation : null}
            send={send}
          />
        )}
      </div>
    </GlassToast>
  );
}

function QuestionBody({
  entry,
  question,
  send,
}: {
  entry: ShownChatNotice;
  question: NativeQuestion;
  send: Send;
}) {
  const sdk = useSdk();
  const { notice, phase } = entry;
  const options = quickAnswers(question);
  const stacked = options !== null && stackQuickAnswers(options);
  const busy = phase.kind !== "card";

  const identity = { id: question.id, revision: question.revision };

  const resolve = async (answer: QuestionAnswer | null, detail: string) => {
    send({ type: "send", noticeId: notice.id });

    try {
      await sdk.experimental_attention.command({
        threadId: notice.threadId,
        command:
          answer === null
            ? { action: "skip", ...identity }
            : { action: "answer", ...identity, answer },
      });
      send({ type: "sent", noticeId: notice.id, detail });
    } catch (error) {
      send({
        type: "fail",
        noticeId: notice.id,
        error: "Could not send. Try again.",
      });

      if (options === null) throw error;
    }
  };

  if (options === null) {
    const {
      prompt,
      shortLabel,
      multiSelect,
      allowFreeText,
      additiveNotes,
      mode,
      context,
      options: choices,
    } = question.question;

    const id = `${question.id}:${question.revision}`;

    return (
      <NoticeOutcome phase={phase} indent={false}>
        <div className="@container mt-2.5 px-1 pb-1">
          <QuestionForm
            key={id}
            draftKey={`${notice.threadId}:notice:${id}`}
            questions={[
              {
                id,
                prompt,
                shortLabel,
                multiSelect,
                allowFreeText,
                additiveNotes,
                optional: mode === "optional",
                context: context ?? undefined,
                options: choices.map(
                  ({ value, label, recommended, description, preview }) => ({
                    value,
                    label,
                    recommended,
                    description: description ?? undefined,
                    preview: preview ?? undefined,
                  }),
                ),
              },
            ]}
            disabled={busy}
            cancelDisabled={busy}
            cancelLabel="Skip"
            onSubmit={(answers) => resolve(answers[id]!, "Sent")}
            onCancel={() => resolve(null, "Skipped")}
          />
        </div>
      </NoticeOutcome>
    );
  }

  return (
    <>
      <NoticeText>{question.question.prompt}</NoticeText>
      <NoticeOutcome phase={phase} indent={!stacked}>
        <div
          data-chat-notice-choices={stacked ? "stacked" : "inline"}
          className={
            stacked
              ? "mt-3 flex flex-col gap-2"
              : "relative ml-9 mt-2.5 flex shrink-0 flex-wrap gap-1.5"
          }
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={busy}
              aria-label={
                option.recommended ? `${option.label} (Recommended)` : undefined
              }
              onClick={() =>
                void resolve(
                  { selected: [option.value] },
                  `Sent “${option.label}”`,
                )
              }
              className={quickAnswerClassName(option.recommended, stacked)}
            >
              <span className="min-w-0">
                {option.label}
                {option.recommended ? (
                  <span aria-hidden className="ml-1 text-2xs opacity-70">
                    ★
                  </span>
                ) : null}
              </span>
            </button>
          ))}
        </div>
      </NoticeOutcome>
    </>
  );
}

function FailedBody({
  entry,
  state,
  send,
}: {
  entry: ShownChatNotice;
  state: ContinuationState | null;
  send: Send;
}) {
  const sdk = useSdk();
  const { notice, phase } = entry;

  const resumable =
    state !== null &&
    state.available &&
    state.action !== "unavailable" &&
    !state.pending;

  const resume = () => {
    send({ type: "send", noticeId: notice.id });
    sdk.threads.experimental_continue({ threadId: notice.threadId }).then(
      (result) =>
        send(
          result.outcome === "blocked"
            ? {
                type: "fail",
                noticeId: notice.id,
                error: result.message ?? "Could not continue. Try again.",
              }
            : { type: "sent", noticeId: notice.id, detail: "Continuing" },
        ),
      () =>
        send({
          type: "fail",
          noticeId: notice.id,
          error: "Could not continue. Try again.",
        }),
    );
  };

  return (
    <>
      <NoticeText>{state?.message ?? notice.body}</NoticeText>
      <NoticeOutcome phase={phase}>
        {resumable ? (
          <div className="relative ml-9 mt-2.5 flex shrink-0 flex-wrap gap-1.5">
            <button
              type="button"
              disabled={phase.kind !== "card"}
              onClick={resume}
              className={PRIMARY_CHOICE}
            >
              Continue
            </button>
          </div>
        ) : state?.pending === true ? (
          <p
            role="status"
            className="relative ml-9 mt-2.5 shrink-0 text-xs text-muted-foreground"
          >
            Automatic recovery pending
          </p>
        ) : null}
      </NoticeOutcome>
    </>
  );
}

function NoticeText({ children }: { children: ReactNode }) {
  return (
    <p className="relative ml-9 mt-2 whitespace-pre-wrap text-sm leading-normal text-foreground [overflow-wrap:anywhere]">
      {children}
    </p>
  );
}

function NoticeOutcome({
  phase,
  indent = true,
  children,
}: {
  phase: ShownChatNoticePhase;
  indent?: boolean;
  children: ReactNode;
}) {
  if (phase.kind === "sent")
    return (
      <p
        role="status"
        className="relative ml-9 mt-2.5 flex shrink-0 items-start gap-1.5 text-xs font-semibold leading-snug text-foreground"
      >
        <Icon
          name="Check"
          className="mt-0.5 size-2.5 shrink-0 text-success-foreground"
          aria-hidden
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">{phase.detail}</span>
      </p>
    );

  return (
    <>
      {children}
      {phase.kind === "card" && phase.error !== null ? (
        <p
          role="alert"
          className={`relative ${indent ? "ml-9 " : ""}mt-1.5 shrink-0 text-xs text-destructive-text [overflow-wrap:anywhere]`}
        >
          {phase.error}
        </p>
      ) : null}
    </>
  );
}

function CountdownRing({ countdown }: { countdown: Countdown }) {
  const circle = useRef<SVGCircleElement>(null);

  useLayoutEffect(() => {
    const node = circle.current;

    if (node === null) return;

    const animation = node.animate(
      [{ strokeDashoffset: "0px" }, { strokeDashoffset: `${RING_LENGTH}px` }],
      { duration: COUNTDOWN_MS, fill: "forwards" },
    );

    animation.currentTime = countdownElapsed(countdown, Date.now());

    if (countdown.runningSince === null) animation.pause();

    return () => animation.cancel();
  }, [countdown]);

  return (
    <svg
      aria-hidden
      data-countdown-ring=""
      viewBox="0 0 24 24"
      className="pointer-events-none absolute inset-0.5 size-6 -rotate-90 motion-reduce:hidden"
    >
      <circle
        ref={circle}
        cx="12"
        cy="12"
        r="10"
        fill="none"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeDasharray={RING_LENGTH}
        className="stroke-muted-foreground/35"
      />
    </svg>
  );
}

async function readOpenQuestion(
  sdk: experimental_PluginBrowserSdk,
  threadId: string,
  signal: AbortSignal,
): Promise<NoticeContent> {
  return {
    tone: "needs-you",
    question: openNativeQuestion(
      (await sdk.experimental_attention.history({ threadId, signal }))
        .questions,
    ),
  };
}

async function readNoQuestion(): Promise<NoticeContent> {
  return { tone: "needs-you", question: null };
}

async function readContinuation(
  sdk: experimental_PluginBrowserSdk,
  threadId: string,
  signal: AbortSignal,
): Promise<NoticeContent> {
  return {
    tone: "failed",
    continuation: await sdk.threads.experimental_continuationState({
      threadId,
      signal,
    }),
  };
}

function useThreadRead<T>(
  read: (
    sdk: experimental_PluginBrowserSdk,
    threadId: string,
    signal: AbortSignal,
  ) => Promise<T>,
  threadId: string,
  version: string,
): Remote<T> {
  const sdk = useSdk();

  const [result, setResult] = useState<{
    key: string;
    remote: Remote<T>;
  } | null>(null);

  const key = `${threadId}:${version}`;

  useEffect(() => {
    const controller = new AbortController();

    read(sdk, threadId, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted)
          setResult({ key, remote: { status: "ready", value } });
      },
      () => {
        if (!controller.signal.aborted)
          setResult({ key, remote: { status: "failed" } });
      },
    );

    return () => controller.abort();
  }, [read, sdk, threadId, key]);

  return result?.key === key ? result.remote : { status: "loading" };
}

function useClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);

    return () => window.clearInterval(timer);
  }, [active]);

  return now;
}

function useChatNoticePlacement(
  active: boolean,
  openThreadId: string | null,
): ChatNoticePlacement {
  const [placement, setPlacement] =
    useState<ChatNoticePlacement>(INITIAL_PLACEMENT);

  useLayoutEffect(() => {
    if (!active) return;
    let frame = 0;
    let observed: readonly Element[] = [];
    const observer = new ResizeObserver(schedule);

    function measure() {
      const { layout, targets } = measureLayout();
      const next = placeChatNotices(layout);

      setPlacement((current) =>
        samePlacement(current, next) ? current : next,
      );

      if (
        targets.length !== observed.length ||
        targets.some((target, index) => target !== observed[index])
      ) {
        observer.disconnect();

        for (const target of targets) observer.observe(target);
        observed = targets;
      }
    }

    function schedule() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measure);
    }

    measure();
    schedule();
    window.addEventListener("resize", schedule);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [active, openThreadId]);

  return placement;
}

function measureLayout(): {
  layout: ChatNoticeLayout;
  targets: readonly Element[];
} {
  const shell = document.querySelector("[data-app-content-shell]");
  const scope = shell ?? document.body;
  const column = leftmost(scope.querySelectorAll("[data-page-content-column]"));

  const viewport =
    column?.element.closest("[data-page-scroll-viewport]") ??
    leftmost(scope.querySelectorAll("[data-page-scroll-viewport]"))?.element ??
    null;

  return {
    layout: {
      shell:
        shell === null
          ? {
              left: 0,
              top: 0,
              width: window.innerWidth,
              height: window.innerHeight,
            }
          : shell.getBoundingClientRect(),
      column: column?.rect ?? null,
      viewportTop:
        viewport === null ? null : viewport.getBoundingClientRect().top,
      cardWidth: CARD_WIDTH,
      compact: window.innerWidth <= COMPACT_MAX_WIDTH,
    },
    targets: [shell, column?.element ?? null, viewport].filter(
      (target): target is Element => target !== null,
    ),
  };
}

function leftmost(
  elements: Iterable<Element>,
): { element: Element; rect: PlacementRect } | null {
  let found: { element: Element; rect: PlacementRect } | null = null;

  for (const element of elements) {
    const rect = element.getBoundingClientRect();

    if (rect.width <= 0 || rect.height <= 0) continue;

    if (found === null || rect.left < found.rect.left)
      found = { element, rect };
  }

  return found;
}

function samePlacement(
  left: ChatNoticePlacement,
  right: ChatNoticePlacement,
): boolean {
  return (
    left.mode === right.mode &&
    left.left === right.left &&
    left.top === right.top &&
    left.width === right.width &&
    left.compact === right.compact
  );
}

function keepsFocus(event: FocusEvent<HTMLElement>): boolean {
  return (
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  );
}

function noticeAge(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);

  if (minutes < 1) return "now";

  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);

  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
