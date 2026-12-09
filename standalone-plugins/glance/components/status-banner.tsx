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
import { concreteNextActors, formatNextActors } from "./presentation";

export interface StatusBannerProps {
  threadId: string;
  work: WorkSummary;
  className?: string;
}

type BannerEntry =
  | {
      key: string;
      kind: "failed";
      icon: string;
      tone: StatusTone;
      title: string;
      text: string;
      next: string;
      targetThreadId: string;
      failureId: string | null;
      turnId: string | null;
      noticeAction: null;
    }
  | {
      key: string;
      kind: "blocked";
      icon: string;
      tone: StatusTone;
      title: string;
      text: string;
      next: string;
      targetThreadId: null;
      failureId: null;
      turnId: null;
      noticeAction: null;
    }
  | {
      key: string;
      kind: "notice";
      icon: string;
      tone: StatusTone;
      title: string;
      text: string;
      next: string | null;
      targetThreadId: string | null;
      failureId: null;
      turnId: null;
      noticeAction: NoticeAction | null;
    };

type BannerActionState =
  | { kind: "idle" }
  | { kind: "retrying"; key: string }
  | { kind: "dismissing"; key: string }
  | { kind: "error"; key: string; message: string };

/** Returns true when work state contains an actionable failure, blocker, or notice. */
export function hasActionableWorkBanner(work: WorkSummary | null): boolean {
  if (work === null) return false;

  if (work.primary.label === "failed" || work.primary.label === "blocked") return true;

  return (work.notices?.length ?? 0) > 0;
}

function buildBannerEntries(threadId: string, work: WorkSummary): BannerEntry[] {
  const entries: BannerEntry[] = [];

  if (work.primary.label === "failed") {
    const primaryFailure = work.failures[0];
    const extraCount = work.failures.length > 1 ? work.failures.length - 1 : 0;
    const targetThreadId = primaryFailure?.sourceId ?? threadId;
    const baseText = primaryFailure ? primaryFailure.text : work.primary.reason.text;
    const text = extraCount > 0 ? `${baseText} (+${extraCount} more)` : baseText;

    const next =
      primaryFailure?.next ?? formatNextActors("failed", work) ?? "You · Retry or dismiss";

    entries.push({
      key: `failed:${primaryFailure?.failureId ?? targetThreadId}`,
      kind: "failed",
      icon: "CircleX",
      tone: "error",
      title: targetThreadId !== threadId ? "Child run failed" : "Run failed",
      text,
      next,
      targetThreadId,
      failureId: primaryFailure?.failureId ?? null,
      turnId: primaryFailure?.turnId ?? null,
      noticeAction: null,
    });
  } else if (work.primary.label === "blocked") {
    const concrete = concreteNextActors(work);
    const next = concrete.length > 0 ? concrete.join(", ") : "Resolve the blocker to continue.";

    entries.push({
      key: `blocked:${threadId}`,
      kind: "blocked",
      icon: "Unavailable",
      tone: "error",
      title: "Blocked",
      text: work.primary.reason.text,
      next,
      targetThreadId: null,
      failureId: null,
      turnId: null,
      noticeAction: null,
    });
  }

  for (const notice of work.notices ?? []) {
    const tone: StatusTone = notice.severity === "warning" ? "warning" : "neutral";
    const icon = notice.severity === "warning" ? "AlertTriangle" : "Info";

    entries.push({
      key: `notice:${notice.id}`,
      kind: "notice",
      icon,
      tone,
      title: notice.title,
      text: notice.text,
      next: notice.next ?? null,
      targetThreadId: notice.sourceId,
      failureId: null,
      turnId: null,
      noticeAction: notice.action ?? null,
    });
  }

  return entries;
}

/** Renders one-row status banners with explicit failure reasons and recovery actions. */
export function StatusBanner({ threadId, work, className }: StatusBannerProps) {
  const rpc = useRpc<GlanceRpcContract>();
  const navigate = experimental_useAppNavigate();
  const [actionState, setActionState] = useState<BannerActionState>({ kind: "idle" });
  const pending = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const entries = buildBannerEntries(threadId, work);

  if (entries.length === 0) return null;

  type BannerRpcResult = { ok: true };

  const runAction = (
    nextPending: BannerActionState,
    key: string,
    fallbackError: string,
    task: () => Promise<BannerRpcResult>,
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
    <div className={className ? `space-y-1.5 ${className}` : "space-y-1.5"}>
      {entries.map((entry) => {
        const isRetrying = actionState.kind === "retrying" && actionState.key === entry.key;
        const isDismissing = actionState.kind === "dismissing" && actionState.key === entry.key;
        const busy = isRetrying || isDismissing;

        const childThreadId =
          entry.targetThreadId !== null && entry.targetThreadId !== threadId
            ? entry.targetThreadId
            : null;

        const canRetry =
          entry.kind === "failed" || (entry.kind === "notice" && entry.targetThreadId !== null);

        const canDismiss = entry.kind === "failed" || entry.noticeAction !== null;

        const hasActions = childThreadId !== null || canRetry || canDismiss;

        return (
          <Notice
            key={entry.key}
            tone={entry.tone}
            icon={entry.icon}
            role={entry.tone === "error" ? "alert" : "status"}
            aria-label={entry.title}
            data-glance-status-banner={entry.kind}
            heading={entry.title}
            meta={entry.next === null ? null : `Next: ${entry.next}`}
            actions={
              hasActions ? (
                <>
                  {childThreadId !== null ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() =>
                        navigate.toThread(childThreadId, {
                          experimental_userInitiated: true,
                        })
                      }
                    >
                      <Icon name="ArrowUpRight" aria-hidden="true" />
                      <span>Open failed chat</span>
                    </Button>
                  ) : null}

                  {canRetry ? (
                    <Button
                      variant="soft"
                      size="xs"
                      disabled={busy}
                      onClick={() => {
                        const target = entry.targetThreadId ?? threadId;

                        runAction(
                          { kind: "retrying", key: entry.key },
                          entry.key,
                          "Could not retry run. Try again.",
                          () => rpc.call("work.retryFailure", { threadId: target }),
                        );
                      }}
                    >
                      {isRetrying ? "Retrying…" : "Retry"}
                    </Button>
                  ) : null}

                  {canDismiss ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => {
                        const target = entry.targetThreadId ?? threadId;

                        runAction(
                          { kind: "dismissing", key: entry.key },
                          entry.key,
                          "Could not dismiss status. Try again.",
                          () =>
                            rpc.call("work.dismissFailure", {
                              threadId: target,
                              failureId: entry.failureId,
                              turnId: entry.turnId,
                              noticeAction: entry.noticeAction,
                            }),
                        );
                      }}
                    >
                      {isDismissing ? "Dismissing…" : "Dismiss"}
                    </Button>
                  ) : null}
                </>
              ) : null
            }
            footer={
              actionState.kind === "error" && actionState.key === entry.key ? (
                <p role="alert" className="pl-5.5 text-destructive-text">
                  {actionState.message}
                </p>
              ) : null
            }
          >
            {entry.text}
          </Notice>
        );
      })}
    </div>
  );
}
