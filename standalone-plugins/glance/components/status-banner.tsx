import { useEffect, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import type { StatusTone } from "@omnyo/shared-ui/status-row";
import type { GlanceRpcContract, NoticeAction } from "../contract";
import type { WorkSummary } from "./chat-card";

export interface StatusBannerProps {
  threadId: string;
  work: WorkSummary | null;
  surface?: "composer" | "card";
}

type WorkFailure = WorkSummary["failures"][number];

type FailureOrigin = { kind: "child"; threadId: string } | { kind: "run" } | { kind: "job" };

type BannerEntry =
  | {
      key: string;
      kind: "failed";
      origin: FailureOrigin;
      title: string;
      text: string;
      next: string | null;
      more: string[];
      failureId: string | null;
      turnId: string | null;
    }
  | {
      key: string;
      kind: "blocked";
      title: string;
      text: string;
    }
  | {
      key: string;
      kind: "notice";
      tone: StatusTone;
      title: string;
      text: string;
      next: string | null;
      targetThreadId: string | null;
      noticeAction: NoticeAction | null;
    };

type BannerActionState =
  | { kind: "idle" }
  | { kind: "retrying"; key: string }
  | { kind: "dismissing"; key: string }
  | { kind: "error"; key: string; message: string };

const failureTitles: Record<FailureOrigin["kind"], string> = {
  child: "Child chat failed",
  run: "Run failed",
  job: "Background job failed",
};

function failureOrigin(failure: WorkFailure | undefined, threadId: string): FailureOrigin {
  if (failure === undefined || failure.sourceId === null || failure.sourceId === threadId)
    return { kind: "run" };

  if (failure.code === "child-failed") return { kind: "child", threadId: failure.sourceId };

  return { kind: "job" };
}

function buildBannerEntries(threadId: string, work: WorkSummary): BannerEntry[] {
  const entries: BannerEntry[] = [];

  if (work.primary.label === "failed") {
    const [primaryFailure, ...otherFailures] = work.failures;
    const origin = failureOrigin(primaryFailure, threadId);

    entries.push({
      key: `failed:${primaryFailure?.failureId ?? primaryFailure?.sourceId ?? threadId}`,
      kind: "failed",
      origin,
      title: failureTitles[origin.kind],
      text: primaryFailure?.text ?? work.primary.reason.text,
      next: primaryFailure?.next ?? null,
      more: otherFailures.map((failure) => failure.text),
      failureId: primaryFailure?.failureId ?? null,
      turnId: primaryFailure?.turnId ?? null,
    });
  } else if (work.primary.label === "blocked") {
    entries.push({
      key: `blocked:${threadId}`,
      kind: "blocked",
      title: "Blocked",
      text: work.primary.reason.text,
    });
  }

  for (const notice of work.notices ?? []) {
    entries.push({
      key: `notice:${notice.id}`,
      kind: "notice",
      tone: notice.severity === "warning" ? "warning" : "neutral",
      title: notice.title,
      text: notice.text,
      next: notice.next ?? null,
      targetThreadId: notice.sourceId,
      noticeAction: notice.action ?? null,
    });
  }

  return entries;
}

function entryIcon(entry: BannerEntry): string {
  if (entry.kind === "failed") return "CircleX";

  if (entry.kind === "blocked") return "Unavailable";

  return entry.tone === "warning" ? "AlertTriangle" : "Info";
}

function actionThreadId(entry: BannerEntry, threadId: string): string | null {
  if (entry.kind === "notice") return entry.targetThreadId ?? threadId;

  if (entry.kind === "blocked") return null;

  if (entry.origin.kind === "child") return entry.origin.threadId;

  return entry.origin.kind === "run" ? threadId : null;
}

/** Renders compact status banners that say what failed and offer only actions that work for its source. */
export function StatusBanner({ threadId, work, surface = "card" }: StatusBannerProps) {
  const rpc = useRpc<GlanceRpcContract>();
  const navigate = experimental_useAppNavigate();
  const [actionState, setActionState] = useState<BannerActionState>({ kind: "idle" });
  const [expanded, setExpanded] = useState<string | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const isSelfFailure =
    work?.primary.label === "failed" &&
    work.failures.every((failure) => (failure.sourceId ?? threadId) === threadId);

  const belongsInComposer = (entry: BannerEntry) => entry.kind !== "failed" || !isSelfFailure;
  const entries = work === null ? [] : buildBannerEntries(threadId, work);
  const visibleEntries = surface === "composer" ? entries.filter(belongsInComposer) : entries;

  if (visibleEntries.length === 0) return null;

  const runAction = (
    nextPending: BannerActionState,
    key: string,
    fallbackError: string,
    task: () => Promise<{ ok: true }>,
  ) => {
    if (pending.current) return;

    pending.current = true;
    setActionState(nextPending);

    void task()
      .then(
        () => {
          if (mounted.current) setActionState({ kind: "idle" });
        },
        (reason) => {
          if (!mounted.current) return;
          const message = reason instanceof Error ? reason.message : fallbackError;
          setActionState({ kind: "error", key, message });
        },
      )
      .finally(() => {
        pending.current = false;
      });
  };

  return (
    <div
      data-glance-status-surface={surface}
      className={surface === "composer" ? "flex flex-col" : "flex flex-col gap-1.5"}
    >
      {visibleEntries.map((entry) => {
        const isRetrying = actionState.kind === "retrying" && actionState.key === entry.key;
        const isDismissing = actionState.kind === "dismissing" && actionState.key === entry.key;
        const busy = isRetrying || isDismissing;
        const target = actionThreadId(entry, threadId);

        const openThreadId =
          entry.kind === "failed" && entry.origin.kind === "child" ? entry.origin.threadId : null;

        const canRetry =
          (entry.kind === "failed" && target !== null) ||
          (entry.kind === "notice" && entry.targetThreadId !== null);

        const canDismiss =
          (entry.kind === "failed" && target !== null) ||
          (entry.kind === "notice" && entry.noticeAction !== null);

        const more = entry.kind === "failed" ? entry.more : [];
        const showMore = more.length > 0 && expanded === entry.key;
        const next = entry.kind === "blocked" ? null : entry.next;
        const actionError = actionState.kind === "error" && actionState.key === entry.key;

        const retry = () => {
          if (target === null) return;

          runAction(
            { kind: "retrying", key: entry.key },
            entry.key,
            "Could not retry run. Try again.",
            () => rpc.call("work.retryFailure", { threadId: target }),
          );
        };

        const dismiss = () => {
          if (target === null) return;

          runAction(
            { kind: "dismissing", key: entry.key },
            entry.key,
            "Could not dismiss status. Try again.",
            () =>
              rpc.call("work.dismissFailure", {
                threadId: target,
                failureId: entry.kind === "failed" ? entry.failureId : null,
                turnId: entry.kind === "failed" ? entry.turnId : null,
                noticeAction: entry.kind === "notice" ? entry.noticeAction : null,
              }),
          );
        };

        return (
          <Notice
            key={entry.key}
            variant={surface === "composer" ? "bare" : "framed"}
            className={surface === "composer" ? "px-4 py-1.5" : undefined}
            tone={entry.kind === "notice" ? entry.tone : "error"}
            icon={entryIcon(entry)}
            role={entry.kind === "notice" ? "status" : "alert"}
            aria-label={entry.title}
            data-glance-status-banner={entry.kind}
            data-glance-status-shared={
              surface === "card" && belongsInComposer(entry) ? "" : undefined
            }
            heading={entry.title}
            meta={
              more.length > 0 ? (
                <button
                  type="button"
                  aria-expanded={showMore}
                  className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => setExpanded(showMore ? null : entry.key)}
                >
                  {showMore ? "Show less" : `+${more.length} more`}
                </button>
              ) : null
            }
            actions={
              openThreadId !== null || canRetry || canDismiss ? (
                <>
                  {openThreadId !== null ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() =>
                        navigate.toThread(openThreadId, {
                          experimental_userInitiated: true,
                        })
                      }
                    >
                      <Icon name="ArrowUpRight" aria-hidden="true" />
                      <span>Open chat</span>
                    </Button>
                  ) : null}

                  {canRetry ? (
                    <Button variant="soft" size="xs" disabled={busy} onClick={retry}>
                      {isRetrying ? "Retrying…" : "Retry"}
                    </Button>
                  ) : null}

                  {canDismiss ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      disabled={busy}
                      aria-label={isDismissing ? "Dismissing…" : "Dismiss"}
                      className="text-muted-foreground hover:text-foreground"
                      onClick={dismiss}
                    >
                      <Icon name="X" aria-hidden="true" />
                    </Button>
                  ) : null}
                </>
              ) : null
            }
            footer={
              showMore || actionError ? (
                <div className="space-y-0.5 pl-5.5">
                  {showMore ? (
                    <ul className="space-y-0.5 text-muted-foreground">
                      {more.map((text, index) => (
                        <li key={`${index}:${text}`}>{text}</li>
                      ))}
                    </ul>
                  ) : null}
                  {actionError ? (
                    <p role="alert" className="text-destructive-text">
                      {actionState.message}
                    </p>
                  ) : null}
                </div>
              ) : null
            }
          >
            {entry.text}
            {next === null ? null : <span className="text-muted-foreground"> {next}</span>}
          </Notice>
        );
      })}
    </div>
  );
}
