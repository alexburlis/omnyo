import { useEffect, useRef, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";
import type { StatusTone } from "@omnyo/shared-ui/status-row";
import { z } from "zod";
import type { WorkSummary } from "./chat-card";

export interface StatusBannerProps {
  threadId: string;
  work: WorkSummary | null;
  surface?: "composer" | "card";
}

type WorkFailure = WorkSummary["failures"][number];

type NoticeAction = NonNullable<WorkSummary["notices"]>[number]["action"];

const smDismissOutputSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.object({ dismissedAt: z.number().nonnegative() }) }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

function skippedStep(action: NoticeAction) {
  if (action?.pluginId !== "state-machines" || action.kind !== "dismiss-skipped") return null;
  const { refId } = action;
  const separator = refId.indexOf(":");

  if (separator <= 0 || separator >= refId.length - 1) return null;

  return { instanceId: refId.slice(0, separator), invocationId: refId.slice(separator + 1) };
}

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
      step: ReturnType<typeof skippedStep>;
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
      step: skippedStep(notice.action),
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
  if (entry.kind === "notice") return entry.targetThreadId;

  if (entry.kind === "blocked") return null;

  if (entry.origin.kind === "child") return entry.origin.threadId;

  return entry.origin.kind === "run" ? threadId : null;
}

function dismissAction(sdk: ReturnType<typeof useSdk>, entry: BannerEntry, target: string | null) {
  if (entry.kind === "failed" && target !== null && entry.failureId) {
    const { failureId, turnId } = entry;

    return async () => {
      await sdk.experimental_inbox.acknowledgeFailure({
        threadId: target,
        failureId,
        turnId,
        reason: "Dismissed in Glance",
      });
    };
  }

  if (entry.kind !== "notice" || !entry.step) return null;
  const input = entry.step;

  return async () => {
    const result = await sdk.plugins.callRpc({
      pluginId: "state-machines",
      method: "sm_exception_dismiss",
      input,
      outputSchema: smDismissOutputSchema,
    });

    if (!result.ok) throw new Error(result.error.message);
  };
}

/** Renders compact status banners that say what failed and offer only actions that work for its source. */
export function StatusBanner({ threadId, work, surface = "card" }: StatusBannerProps) {
  const sdk = useSdk();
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

  const runAction = async (
    kind: "retrying" | "dismissing",
    key: string,
    task: () => Promise<void>,
  ) => {
    if (pending.current) return;
    pending.current = true;
    setActionState({ kind, key });

    try {
      await task();

      if (mounted.current) setActionState({ kind: "idle" });
    } catch (reason) {
      if (!mounted.current) return;

      const fallback =
        kind === "retrying"
          ? "Could not retry run. Try again."
          : "Could not dismiss status. Try again.";

      setActionState({
        kind: "error",
        key,
        message: reason instanceof Error ? reason.message : fallback,
      });
    } finally {
      pending.current = false;
    }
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

        const dismiss = dismissAction(sdk, entry, target);
        const more = entry.kind === "failed" ? entry.more : [];
        const showMore = more.length > 0 && expanded === entry.key;
        const next = entry.kind === "blocked" ? null : entry.next;
        const actionError = actionState.kind === "error" && actionState.key === entry.key;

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
              target !== null || dismiss ? (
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

                  {target !== null ? (
                    <Button
                      variant="soft"
                      size="xs"
                      disabled={busy}
                      onClick={() =>
                        void runAction("retrying", entry.key, async () => {
                          await sdk.threads.experimental_continue({ threadId: target, now: true });
                        })
                      }
                    >
                      {isRetrying ? "Retrying…" : "Retry"}
                    </Button>
                  ) : null}

                  {dismiss ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      disabled={busy}
                      aria-label={isDismissing ? "Dismissing…" : "Dismiss"}
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => void runAction("dismissing", entry.key, dismiss)}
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
