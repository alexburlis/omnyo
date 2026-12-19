import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  inboxProposal,
  isTriageableNeedsYouEntry,
  type InboxActRequest,
  type InboxEntry,
} from "@omnyo/domain";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { PluginHookBoundary } from "@/components/plugin/PluginHookBoundary";
import { appToast } from "@/components/ui/app-toast";
import { useInboxSnapshot } from "@/hooks/queries/use-inbox-snapshot";
import {
  countNeedsYou,
  inboxNeedsYouEntries,
  reconcileNeedsYouReviews,
  NEEDS_YOU_ROUTE_PATH,
  RECENT_NOTIFICATIONS_PATH,
  type NeedsYouRow,
} from "@/lib/needs-you-model";
import {
  consumeNotificationCenterRequest,
  useNotificationCenterState,
} from "@/lib/notifications/notification-store";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { getThreadRoutePath } from "@/lib/route-paths";
import { clearMinimizedDecisionRequests } from "@/components/thread/decision-view/decision-view-store";
import {
  buildNeedsYouTriagePath,
  selectNeedsYouTriageQueue,
} from "@/components/thread/decision-view/needs-you-triage";
import { formatErrorForDisplay } from "@/lib/http-error";
import { sdk } from "@/lib/sdk";
import { runInboxAct, runInboxUndo } from "@/lib/plugin-bound-sdk";
import {
  beginContinueThreadTransaction,
  rollbackContinueThreadTransaction,
  settleContinueThreadTransaction,
} from "@/hooks/cache-owners/thread-continuation-cache-owner";
import {
  usePluginSlots,
  type ExperimentalNeedsYouSourceSlot,
} from "@/lib/plugin-slots";

const EMPTY_ITEMS: readonly ExperimentalNeedsYouItem[] = [];

type PendingMove = "archive" | "undo";

interface NeedsYouState {
  rows: readonly NeedsYouRow[];
  pending: ReadonlyMap<string, PendingMove>;
  generatedAt: number | null;
  loading: boolean;
  unavailable: boolean;
  enabled: boolean;
  pageOpen: boolean;
  openPage(): void;
  startTriage: (() => void) | null;
  triageCount: number;
  refresh(): void;
  archive(row: NeedsYouRow): void;
  counts: ReturnType<typeof countNeedsYou>;
}

const NeedsYouContext = createContext<NeedsYouState>({
  rows: [],
  pending: new Map(),
  generatedAt: null,
  loading: false,
  unavailable: false,
  enabled: false,
  pageOpen: false,
  openPage: () => {},
  startTriage: null,
  triageCount: 0,
  refresh: () => {},
  archive: () => {},
  counts: countNeedsYou([]),
});

export function useNeedsYou() {
  return useContext(NeedsYouContext);
}

const SourceObserver = memo(function SourceObserver({
  source,
  onChange,
}: {
  source: ExperimentalNeedsYouSourceSlot;
  onChange: (key: string, items: readonly ExperimentalNeedsYouItem[]) => void;
}) {
  const items = source.useItems({ includeArchivedReviewClaims: true });
  const key = `${source.pluginId}/${source.id}`;

  useEffect(() => {
    onChange(key, items);
  }, [items, key, onChange]);
  useEffect(() => () => onChange(key, EMPTY_ITEMS), [key, onChange]);

  return null;
});

function errorDescription(error: unknown): string | undefined {
  if (error === undefined || error === null) return undefined;

  return error instanceof Error ||
    (typeof error === "object" && "message" in error)
    ? formatErrorForDisplay(error)
    : undefined;
}

function normalizeFailureCompareText(text: string): string {
  return text
    .trim()
    .replace(/^failed:\s*/iu, "")
    .replace(/\s*\[[A-Za-z0-9_.:-]{2,64}\]$/u, "")
    .replace(/[.!…]+$/u, "")
    .trim()
    .toLowerCase();
}

function toInboxRow(
  entry: InboxEntry,
  navigate: ReturnType<typeof useNavigate>,
  refresh: () => void,
  queryClient: QueryClient,
): NeedsYouRow {
  const primary = entry.card?.primary;
  const proposal = inboxProposal(entry);
  const target = entry.card?.failure?.threadId ?? entry.reason.threadId;

  const causes =
    entry.card?.causes.filter((cause) => cause.summary.length > 0) ?? [];

  const open = () => {
    if (isTriageableNeedsYouEntry(entry)) {
      clearMinimizedDecisionRequests(target);
      void navigate(
        buildNeedsYouTriagePath({
          projectId: entry.projectId,
          threadId: target,
        }),
      );

      return;
    }

    void navigate(
      getThreadRoutePath({ projectId: entry.projectId, threadId: target }),
    );
  };

  const shown = {
    threadId: entry.threadId,
    latch: entry.latch,
    displayedReceiptIds: causes.map((cause) => cause.receiptId),
  };

  const actions: NonNullable<ExperimentalNeedsYouItem["actions"]>[number][] =
    [];

  const act = (request: InboxActRequest) =>
    runInboxAct({
      queryClient,
      request,
      send: async () => {
        const result = await sdk.experimental_inbox.act({ request });

        if (request.action !== "resume" && result.moveId === null) {
          refresh();
          throw new Error(
            "The inbox item changed. Refresh and try again [inbox_updated].",
          );
        }

        return result;
      },
    });

  const dismiss = async (request: InboxActRequest) => {
    const { moveId } = await act(request);

    if (moveId === null) throw new Error("Missing inbox move.");

    return async () => {
      await runInboxUndo({
        moveId,
        queryClient,
        send: () => sdk.experimental_inbox.undo({ moveId }),
      });
    };
  };

  const retryTarget =
    primary?.kind === "problem-chooser" ? primary.targetThreadId : target;

  if (
    (primary?.kind === "problem-chooser" && primary.retryAllowed) ||
    (entry.state === "failed" &&
      primary?.kind !== "resume" &&
      primary?.kind !== "answer" &&
      primary?.kind !== "reply")
  ) {
    actions.push({
      label: "Retry",
      run: async () => {
        const tx = beginContinueThreadTransaction(queryClient, retryTarget);

        try {
          const response = await sdk.threads.experimental_continue({
            threadId: retryTarget,
            now: true,
          });

          settleContinueThreadTransaction(queryClient, tx, response.outcome);
        } catch (error) {
          rollbackContinueThreadTransaction(queryClient, tx);
          throw error;
        }

        refresh();
      },
    });
  } else if (primary?.kind === "resume") {
    actions.push({
      label: "Resume",
      run: async () => {
        await act({
          ...shown,
          action: "resume",
          targetThreadId: primary.targetThreadId,
        });
      },
    });
  } else if (primary?.kind === "answer" || primary?.kind === "reply") {
    actions.push({
      label: primary.kind === "answer" ? "Answer" : "Reply",
      run: open,
    });
  } else if (proposal) {
    actions.push(
      {
        label: "Approve",
        run: async () => {
          await act(proposal.approve);
        },
      },
      {
        label: "Deny",
        run: async () => {
          await act(proposal.deny);
        },
      },
    );
  } else if (primary?.kind === "ok") {
    actions.push({
      label: "OK",
      run: async () => {
        const undo = await dismiss({ ...shown, action: "ok" });
        appToast.message("Inbox updated", {
          undo: () => {
            void undo().catch((error: unknown) =>
              appToast.error("Could not undo", {
                description: errorDescription(error),
              }),
            );
          },
        });
      },
    });
  }

  const failure = entry.card?.failure;
  const description = failure?.reason ?? entry.reason.text;
  const code = failure?.errorCode ?? undefined;

  const rawDetails = proposal
    ? []
    : causes.map((cause) => cause.summary).filter(Boolean);

  const descriptionKey = description
    ? normalizeFailureCompareText(description)
    : null;

  const seenDetails = new Set<string>();

  const details: string[] = proposal
    ? [proposal.explanation, ...proposal.checks]
    : [];

  for (const detail of rawDetails) {
    if (
      description &&
      /^turn finished(?:\s*[×x]\s*\d+)?[.!…]*$/iu.test(detail)
    ) {
      continue;
    }

    const detailKey = normalizeFailureCompareText(detail);

    if (descriptionKey && detailKey === descriptionKey) {
      continue;
    }

    if (seenDetails.has(detailKey)) {
      continue;
    }

    seenDetails.add(detailKey);
    details.push(detail);
  }

  return {
    id: entry.threadId,
    key: `agents/${entry.threadId}/${entry.latch}`,
    space: "agents",
    kind: entry.state === "failed" ? "failed" : "waiting",
    title: entry.title,
    description,
    ...(code ? { code } : {}),
    details,
    projectId: entry.projectId,
    since: Math.max(entry.card?.since ?? 0, entry.sortAt),
    open,
    dismiss: () => dismiss({ ...shown, action: "archive", stopRunning: false }),
    actions,
  };
}

function hasSameItemActions(
  left: ExperimentalNeedsYouItem["actions"],
  right: ExperimentalNeedsYouItem["actions"],
) {
  if (left === right) return true;
  const leftLength = left?.length ?? 0;
  const rightLength = right?.length ?? 0;

  if (leftLength !== rightLength) return false;

  for (let index = 0; index < leftLength; index += 1) {
    if (left?.[index]?.label !== right?.[index]?.label) return false;
  }

  return true;
}

function hasSameItems(
  left: readonly ExperimentalNeedsYouItem[] | undefined,
  right: readonly ExperimentalNeedsYouItem[],
) {
  if (left === undefined || left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;

    if (
      a.id !== b.id ||
      a.space !== b.space ||
      a.kind !== b.kind ||
      a.title !== b.title ||
      a.description !== b.description ||
      a.projectId !== b.projectId ||
      a.since !== b.since ||
      a.code !== b.code ||
      a.experimental_review?.repository !== b.experimental_review?.repository ||
      a.experimental_review?.number !== b.experimental_review?.number ||
      a.experimental_review?.reviewer !== b.experimental_review?.reviewer ||
      a.experimental_review?.source !== b.experimental_review?.source ||
      a.experimental_review?.archived !== b.experimental_review?.archived ||
      !hasSameItemActions(a.actions, b.actions)
    ) {
      return false;
    }
  }

  return true;
}

export function NeedsYouHost({
  children,
  enabled,
}: {
  children: ReactNode;
  enabled: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { pathname } = useLocation();

  const openPage = useCallback(() => {
    void navigate(NEEDS_YOU_ROUTE_PATH);
  }, [navigate]);

  const inbox = useInboxSnapshot({ enabled });
  const { needsYouSources } = usePluginSlots();

  const [pluginItems, setPluginItems] = useState<
    ReadonlyMap<string, readonly ExperimentalNeedsYouItem[]>
  >(() => new Map());

  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());

  const [pending, setPending] = useState<ReadonlyMap<string, PendingMove>>(
    () => new Map(),
  );

  const pendingRef = useRef(pending);
  const notificationCenter = useNotificationCenterState();

  useAppCommandHandler(
    "notifications.open",
    () => {
      openPage();

      return true;
    },
    0,
    enabled,
  );

  useEffect(() => {
    if (!enabled || !consumeNotificationCenterRequest(notificationCenter))
      return;

    void navigate(RECENT_NOTIFICATIONS_PATH, {
      state: { notificationId: notificationCenter.focusedId },
    });
  }, [enabled, navigate, notificationCenter]);

  const publishItems = useCallback(
    (key: string, items: readonly ExperimentalNeedsYouItem[]) => {
      setPluginItems((current) => {
        const previous = current.get(key);

        if (
          previous === items ||
          (items.length === 0 && previous === undefined) ||
          (items.length > 0 && hasSameItems(previous, items))
        ) {
          return current;
        }

        const next = new Map(current);

        if (items.length === 0) next.delete(key);
        else next.set(key, items);

        return next;
      });
    },
    [],
  );

  const allRows = useMemo(
    () =>
      reconcileNeedsYouReviews([
        ...inboxNeedsYouEntries(inbox.snapshot).map((entry) =>
          toInboxRow(entry, navigate, inbox.refresh, queryClient),
        ),
        ...Array.from(pluginItems, ([key, items]) =>
          items.map((item) => ({
            ...item,
            key: JSON.stringify([key, item.id, item.since]),
          })),
        ).flat(),
      ]),
    [inbox.snapshot, inbox.refresh, navigate, pluginItems, queryClient],
  );

  const rows = useMemo(
    () =>
      allRows.filter(
        (row) => !hidden.has(row.key) && pending.get(row.key) !== "archive",
      ),
    [allRows, hidden, pending],
  );

  const counts = useMemo(() => countNeedsYou(rows), [rows]);

  const triageQueue = useMemo(
    () => selectNeedsYouTriageQueue(inboxNeedsYouEntries(inbox.snapshot)),
    [inbox.snapshot],
  );

  const firstTriageTarget = triageQueue[0] ?? null;

  const startTriage = useMemo(
    () =>
      firstTriageTarget === null
        ? null
        : () => {
            clearMinimizedDecisionRequests(firstTriageTarget.threadId);
            void navigate(buildNeedsYouTriagePath(firstTriageTarget));
          },
    [firstTriageTarget, navigate],
  );

  useEffect(() => {
    setHidden((current) => {
      if (current.size === 0) return current;
      const currentKeys = new Set(allRows.map((row) => row.key));
      const retained = [...current].filter((key) => currentKeys.has(key));

      return retained.length === current.size ? current : new Set(retained);
    });
  }, [allRows]);

  const archive = useCallback((row: NeedsYouRow) => {
    const { key } = row;

    if (pendingRef.current.has(key)) return;

    const mark = (move: PendingMove | null) => {
      const next = new Map(pendingRef.current);

      if (move === null) next.delete(key);
      else next.set(key, move);
      pendingRef.current = next;
      setPending(next);
    };

    const hidePluginRow = (hide: boolean) => {
      /** Inbox and review sources own both archive and Undo. */
      if (row.space === "agents" || row.experimental_review) return;
      setHidden((current) => {
        if (current.has(key) === hide) return current;
        const next = new Set(current);

        if (hide) next.add(key);
        else next.delete(key);

        return next;
      });
    };

    const restore = async (undo: () => unknown) => {
      if (pendingRef.current.has(key)) return;
      mark("undo");
      hidePluginRow(false);

      try {
        await undo();
      } catch (error) {
        hidePluginRow(true);
        appToast.error("Could not undo archive", {
          description: errorDescription(error),
        });
      } finally {
        mark(null);
      }
    };

    const dismiss = async () => {
      mark("archive");

      try {
        const undo = await row.dismiss();
        hidePluginRow(true);
        appToast.message("Archived", { undo: () => void restore(undo) });
      } catch (error) {
        appToast.error("Could not archive", {
          description: errorDescription(error),
        });
      } finally {
        mark(null);
      }
    };

    void dismiss();
  }, []);

  const generatedAt = inbox.snapshot?.generatedAt ?? null;
  const loading = inbox.status === "loading";
  const unavailable = inbox.status === "error";
  const pageOpen = pathname === NEEDS_YOU_ROUTE_PATH;
  const triageCount = triageQueue.length;
  const refresh = inbox.refresh;

  const needsYouValue = useMemo<NeedsYouState>(
    () => ({
      rows,
      pending,
      generatedAt,
      loading,
      unavailable,
      refresh,
      counts,
      archive,
      enabled,
      pageOpen,
      openPage,
      startTriage,
      triageCount,
    }),
    [
      archive,
      counts,
      enabled,
      generatedAt,
      loading,
      openPage,
      pageOpen,
      pending,
      refresh,
      rows,
      startTriage,
      triageCount,
      unavailable,
    ],
  );

  return (
    <NeedsYouContext.Provider value={needsYouValue}>
      {enabled
        ? needsYouSources.map((source) => (
            <PluginHookBoundary
              key={`${source.pluginId}/${source.id}/${source.generation}`}
              pluginId={source.pluginId}
              scope={`needsYou:${source.id}`}
              resetKey={String(source.generation)}
            >
              <SourceObserver source={source} onChange={publishItems} />
            </PluginHookBoundary>
          ))
        : null}
      {children}
    </NeedsYouContext.Provider>
  );
}
