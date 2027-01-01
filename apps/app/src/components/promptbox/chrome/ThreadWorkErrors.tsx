import { useEffect, useRef, useState } from "react";
import type { ThreadWorkSummary } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Notice } from "@omnyo/shared-ui/notice";
import { sdk } from "@/lib/sdk";
import { ComposerStripButton, ComposerStripRow } from "./ComposerStripRow";
import {
  useRegisterComposerStripItem,
  useRegisterComposerError,
} from "./composer-chrome-registry";

type WorkFailure = ThreadWorkSummary["failures"][number];

type FailureOrigin = { kind: "run" } | { kind: "job" };

interface WorkErrorEntry {
  key: string;
  kind: "failed" | "blocked";
  origin: FailureOrigin;
  title: string;
  text: string;
  next: string | null;
  more: string[];
  failureId: string | null;
  turnId: string | null;
}

const FAILURE_TITLES: Record<FailureOrigin["kind"], string> = {
  run: "Run failed",
  job: "Background job failed",
};

function failureOrigin(
  failure: WorkFailure | undefined,
  threadId: string,
): FailureOrigin {
  if (
    failure === undefined ||
    failure.sourceId === null ||
    failure.sourceId === threadId
  ) {
    return { kind: "run" };
  }

  return { kind: "job" };
}

function buildWorkErrorEntries(
  threadId: string,
  work: ThreadWorkSummary | null | undefined,
  suppressSelfFailure = true,
): WorkErrorEntry[] {
  if (!work) return [];

  const isSelfFailure =
    work.primary.label === "failed" &&
    work.failures.every(
      (failure) => (failure.sourceId ?? threadId) === threadId,
    );

  if (
    work.primary.label === "failed" &&
    !(suppressSelfFailure && isSelfFailure)
  ) {
    const [primaryFailure, ...otherFailures] = work.failures;
    const origin = failureOrigin(primaryFailure, threadId);

    return [
      {
        key: `failed:${primaryFailure?.failureId ?? primaryFailure?.sourceId ?? threadId}`,
        kind: "failed",
        origin,
        title: FAILURE_TITLES[origin.kind],
        text: primaryFailure?.text ?? work.primary.reason.text,
        next: primaryFailure?.next ?? null,
        more: otherFailures.map((failure) => failure.text),
        failureId: primaryFailure?.failureId ?? null,
        turnId: primaryFailure?.turnId ?? null,
      },
    ];
  }

  if (work.primary.label === "blocked") {
    return [
      {
        key: `blocked:${threadId}`,
        kind: "blocked",
        origin: { kind: "run" },
        title: "Blocked",
        text: work.primary.reason.text,
        next: null,
        more: [],
        failureId: null,
        turnId: null,
      },
    ];
  }

  return [];
}

function targetThreadIdFor(
  entry: WorkErrorEntry,
  threadId: string,
): string | null {
  if (entry.kind === "blocked") return null;

  return entry.origin.kind === "run" ? threadId : null;
}

type ActionState =
  | { kind: "idle" }
  | { kind: "retrying"; key: string }
  | { kind: "dismissing"; key: string }
  | { kind: "error"; key: string; message: string };

function ThreadWorkErrorItem({
  threadId,
  entry,
  compact,
}: {
  threadId: string;
  entry: WorkErrorEntry;
  compact: boolean;
}) {
  const [actionState, setActionState] = useState<ActionState>({ kind: "idle" });
  const [expanded, setExpanded] = useState(false);
  const pendingRef = useRef(false);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const target = targetThreadIdFor(entry, threadId);

  const canDismiss =
    entry.kind === "failed" && target !== null && entry.failureId !== null;

  const isRetrying =
    actionState.kind === "retrying" && actionState.key === entry.key;

  const isDismissing =
    actionState.kind === "dismissing" && actionState.key === entry.key;

  const busy = isRetrying || isDismissing;
  const showMore = entry.more.length > 0 && expanded;

  const actionError =
    actionState.kind === "error" && actionState.key === entry.key;

  const runAction = async (
    kind: "retrying" | "dismissing",
    task: () => Promise<void>,
  ) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setActionState({ kind, key: entry.key });

    try {
      await task();

      if (mountedRef.current) setActionState({ kind: "idle" });
    } catch (reason) {
      if (!mountedRef.current) return;

      setActionState({
        kind: "error",
        key: entry.key,
        message:
          reason instanceof Error
            ? reason.message
            : kind === "retrying"
              ? "Could not retry run. Try again."
              : "Could not dismiss status. Try again.",
      });
    } finally {
      pendingRef.current = false;
    }
  };

  return (
    <Notice
      variant="bare"
      tone="error"
      icon={entry.kind === "blocked" ? "Unavailable" : "CircleX"}
      role="alert"
      aria-label={entry.title}
      data-composer-work-error={entry.kind}
      className={compact ? "items-center" : undefined}
      heading={entry.title}
      meta={
        entry.more.length > 0 ? (
          <button
            type="button"
            aria-expanded={showMore}
            className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => setExpanded((current) => !current)}
          >
            {showMore ? "Show less" : `+${entry.more.length} more`}
          </button>
        ) : null
      }
      actions={
        target !== null || canDismiss ? (
          <>
            {target !== null ? (
              <Button
                type="button"
                variant="soft"
                size="xs"
                disabled={busy}
                onClick={() =>
                  void runAction("retrying", async () => {
                    await sdk.threads.experimental_continue({
                      threadId: target,
                      now: true,
                    });
                  })
                }
              >
                {isRetrying ? "Retrying…" : "Retry"}
              </Button>
            ) : null}
            {canDismiss && entry.failureId !== null && target !== null ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={busy}
                aria-label={isDismissing ? "Dismissing…" : "Dismiss"}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => {
                  const failureId = entry.failureId!;

                  void runAction("dismissing", async () => {
                    await sdk.experimental_inbox.acknowledgeFailure({
                      threadId: target,
                      failureId,
                      turnId: entry.turnId,
                      reason: "Dismissed in composer",
                    });
                  });
                }}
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
                {entry.more.map((text, index) => (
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
      {entry.next === null ? null : (
        <span className="text-muted-foreground"> {entry.next}</span>
      )}
    </Notice>
  );
}

export function ThreadWorkErrorRegistrar({
  threadId,
  work,
  suppressSelfFailure = true,
}: {
  threadId: string;
  work: ThreadWorkSummary | null | undefined;
  suppressSelfFailure?: boolean;
}) {
  const cleanup = work?.notices?.find(
    (n) => n.code === "workspace-cleanup" && n.sourceId === threadId,
  );

  const retryTime =
    cleanup?.retryAt === undefined
      ? null
      : new Date(cleanup.retryAt).toLocaleTimeString(undefined, {
          hour: "2-digit",
          minute: "2-digit",
        });

  const title = retryTime
    ? `${cleanup?.title}. Next attempt at ${retryTime}`
    : cleanup?.title;

  useRegisterComposerStripItem(
    cleanup
      ? {
          id: "workspace-cleanup",
          category: "notice",
          priority: 23,
          drawerGroup: "notices",
          tone: cleanup.severity === "warning" ? "warning" : "neutral",
          version: JSON.stringify(cleanup),
          renderStrip: ({ drawerOpen, toggleDrawer }) => (
            <ComposerStripRow>
              <ComposerStripButton
                drawerOpen={drawerOpen}
                onClick={() => toggleDrawer("notices")}
              >
                <span role="status" className="min-w-0 truncate">
                  {title}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  View details
                </span>
              </ComposerStripButton>
            </ComposerStripRow>
          ),
          renderDrawerSection: () => (
            <p className="text-xs leading-5 text-foreground">
              {title}. {cleanup.text}
            </p>
          ),
        }
      : null,
  );

  const entries =
    cleanup && work?.primary.reason.code === "workspace-cleanup"
      ? []
      : buildWorkErrorEntries(threadId, work, suppressSelfFailure);

  const first = entries[0] ?? null;

  useRegisterComposerError(
    first === null
      ? null
      : {
          id: "thread-work-error",
          priority: 60,
          tone: "error",
          heading: first.title,
          version: `${first.key}:${first.text}:${first.more.length}`,
          renderPrimary: () => (
            <ThreadWorkErrorItem
              threadId={threadId}
              entry={first}
              compact={false}
            />
          ),
          renderCompactRow: () => (
            <ThreadWorkErrorItem threadId={threadId} entry={first} compact />
          ),
        },
  );

  return null;
}
