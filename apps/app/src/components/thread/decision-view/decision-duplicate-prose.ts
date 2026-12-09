import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type {
  PendingInteraction,
  ThreadAttentionSnapshot,
  ThreadQuestion,
} from "@omnyo/domain";
import type {
  TimelineConversationRow,
  TimelineRow,
} from "@omnyo/server-contract";
import { blocksTurn } from "@/components/thread/pending-interactions/interaction-request";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";

export type CollapsedDecisionProseReason =
  | "question"
  | "plan_review"
  | "approval"
  | "prose_ask";

const STORAGE_KEY = "omnyo:collapsed-decision-prose:v1";

const MAX_STORED_THREADS = 200;

const MAX_STORED_IDS_PER_THREAD = 20;

const EMPTY_MAP: ReadonlyMap<string, CollapsedDecisionProseReason> = new Map();

const VALID_REASONS = new Set<CollapsedDecisionProseReason>([
  "question",
  "plan_review",
  "approval",
  "prose_ask",
]);

function isValidReason(value: unknown): value is CollapsedDecisionProseReason {
  return (
    typeof value === "string" &&
    VALID_REASONS.has(value as CollapsedDecisionProseReason)
  );
}

const listeners = new Set<() => void>();

let cache: Map<string, Map<string, CollapsedDecisionProseReason>> | null = null;

function readStorage(): Map<string, Map<string, CollapsedDecisionProseReason>> {
  if (cache !== null) return cache;
  const loaded = new Map<string, Map<string, CollapsedDecisionProseReason>>();

  try {
    const raw =
      typeof window !== "undefined"
        ? window.localStorage.getItem(STORAGE_KEY)
        : null;

    if (raw) {
      const parsed: unknown = JSON.parse(raw);

      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [threadId, entries] of Object.entries(
          parsed as Record<string, unknown>,
        )) {
          const map = new Map<string, CollapsedDecisionProseReason>();

          if (Array.isArray(entries)) {
            for (const entry of entries) {
              if (typeof entry === "string" && entry.length > 0) {
                map.set(entry, "prose_ask");
              }
            }
          } else if (entries && typeof entries === "object") {
            for (const [rowId, reason] of Object.entries(
              entries as Record<string, unknown>,
            )) {
              if (rowId.length > 0 && isValidReason(reason)) {
                map.set(rowId, reason);
              }
            }
          }

          if (map.size > 0) loaded.set(threadId, map);
        }
      }
    }
  } catch {
    return loaded;
  }

  cache = loaded;

  return loaded;
}

function writeStorage(
  next: Map<string, Map<string, CollapsedDecisionProseReason>>,
): void {
  cache = next;

  try {
    if (typeof window === "undefined") return;

    const serialized: Record<
      string,
      Record<string, CollapsedDecisionProseReason>
    > = {};

    const threads = [...next.entries()].slice(-MAX_STORED_THREADS);

    for (const [threadId, rows] of threads) {
      const record: Record<string, CollapsedDecisionProseReason> = {};

      for (const [rowId, reason] of [...rows.entries()].slice(
        -MAX_STORED_IDS_PER_THREAD,
      )) {
        record[rowId] = reason;
      }

      serialized[threadId] = record;
    }

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    return;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export function markProseDecisionCollapsed(
  threadId: string,
  rowId: string,
  reason: CollapsedDecisionProseReason = "prose_ask",
): void {
  const current = readStorage();
  const existing = current.get(threadId);

  if (existing?.get(rowId) === reason) return;

  const next = new Map(current);
  const nextRows = new Map(existing);
  nextRows.set(rowId, reason);
  next.set(threadId, nextRows);
  writeStorage(next);
  emit();
}

export function resetCollapsedDecisionProseForTests(): void {
  cache = new Map();

  try {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    cache = new Map();
  }

  emit();
}

export function useCollapsedProseDecisionIds(
  threadId: string | undefined,
): ReadonlyMap<string, CollapsedDecisionProseReason> {
  return useSyncExternalStore(
    subscribe,
    () => (threadId ? (readStorage().get(threadId) ?? EMPTY_MAP) : EMPTY_MAP),
    () => EMPTY_MAP,
  );
}

const EMPTY_QUESTIONS: readonly ThreadQuestion[] = [];

export function useCachedThreadNativeQuestions(
  threadId: string | undefined,
): readonly ThreadQuestion[] {
  const queryClient = useContext(QueryClientContext) ?? null;

  const subscribeCache = useCallback(
    (onStoreChange: () => void) => {
      if (queryClient === null) return () => {};

      return queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryKey[0] === threadAttentionQueryKey[0]) {
          onStoreChange();
        }
      });
    },
    [queryClient],
  );

  const snapshot = useSyncExternalStore(
    subscribeCache,
    () =>
      queryClient?.getQueryData<ThreadAttentionSnapshot>(
        threadAttentionQueryKey,
      ) ?? null,
    () => null,
  );

  return useMemo(() => {
    if (snapshot === null || threadId === undefined) return EMPTY_QUESTIONS;

    const matching = snapshot.questions.filter(
      (question) => question.threadId === threadId,
    );

    return matching.length === 0 ? EMPTY_QUESTIONS : matching;
  }, [snapshot, threadId]);
}

/**
 * Finds the latest settled assistant message in the current turn (after the
 * most recent user message) created at or before `askedAt`. Returns `null` if
 * no assistant prose preceded the decision in this turn.
 */
export function findCurrentTurnPreDecisionAssistantId(
  rows: readonly TimelineRow[] | undefined,
  askedAt: number,
): string | null {
  if (rows === undefined || rows.length === 0) return null;

  const flat = flattenRows(rows);
  let candidate: AssistantRow | null = null;

  for (const row of flat) {
    if (row.kind !== "conversation") continue;

    if (row.role === "user") {
      candidate = null;
    } else if (isCollapsibleAssistantRow(row) && row.createdAt <= askedAt) {
      candidate = row;
    }
  }

  return candidate?.id ?? null;
}

type AssistantRow = Extract<TimelineConversationRow, { role: "assistant" }>;

function isCollapsibleAssistantRow(row: TimelineRow): row is AssistantRow {
  return (
    row.kind === "conversation" &&
    row.role === "assistant" &&
    row.status !== "streaming" &&
    row.text.trim() !== ""
  );
}

function flattenRows(rows: readonly TimelineRow[]): TimelineRow[] {
  const flat: TimelineRow[] = [];

  const visit = (source: readonly TimelineRow[]) => {
    for (const row of source) {
      flat.push(row);

      if (row.kind === "turn" && row.children !== null) visit(row.children);
    }
  };

  visit(rows);

  return flat;
}

function decisionReasonForWorkRow(
  row: TimelineRow,
): CollapsedDecisionProseReason | null {
  if (row.kind !== "work") return null;

  if (row.workKind === "question") return "question";

  if (row.workKind === "approval") return "approval";

  if (
    (row.workKind === "command" ||
      row.workKind === "file-change" ||
      row.workKind === "tool") &&
    row.approvalStatus !== null
  ) {
    return "approval";
  }

  return null;
}

function activeDecisionReason(
  interactions: readonly PendingInteraction[] | undefined,
  nativeQuestions: readonly ThreadQuestion[] | undefined,
): { reason: CollapsedDecisionProseReason; askedAt: number } | null {
  const blocking = interactions?.find(
    (interaction) =>
      blocksTurn(interaction) &&
      (interaction.status === "pending" ||
        interaction.status === "resolving") &&
      (interaction.payload.kind === "user_question" ||
        interaction.payload.kind === "approval"),
  );

  if (blocking) {
    const reason: CollapsedDecisionProseReason =
      blocking.payload.kind === "user_question"
        ? "question"
        : blocking.payload.kind === "approval" &&
            blocking.payload.subject.kind === "plan"
          ? "plan_review"
          : "approval";

    return { reason, askedAt: blocking.createdAt };
  }

  const requiredNative = nativeQuestions?.find(
    (question) =>
      question.state === "open" && question.question.mode === "required",
  );

  if (requiredNative) {
    return { reason: "question", askedAt: requiredNative.createdAt };
  }

  return null;
}

/**
 * Identifies assistant prose messages whose content duplicates a structured
 * decision (question, plan review, or approval) or was absorbed into an opened
 * prose-ask Decision Screen. Collapsed permanently in the timeline with an
 * inline "Show raw" toggle; messages remain intact in storage and search.
 */
export function selectCollapsedDecisionProseIds({
  rows,
  pendingInteractions,
  nativeQuestions,
  absorbedProseIds,
}: {
  rows: readonly TimelineRow[];
  pendingInteractions?: readonly PendingInteraction[];
  nativeQuestions?: readonly ThreadQuestion[];
  absorbedProseIds?:
    | ReadonlyMap<string, CollapsedDecisionProseReason>
    | ReadonlySet<string>;
}): ReadonlyMap<string, CollapsedDecisionProseReason> {
  const collapsed = new Map<string, CollapsedDecisionProseReason>();
  const flat = flattenRows(rows);
  let pendingAssistant: AssistantRow | null = null;

  for (const row of flat) {
    if (row.kind === "conversation") {
      if (row.role === "user") {
        pendingAssistant = null;
      } else if (isCollapsibleAssistantRow(row)) {
        pendingAssistant = row;
      }

      continue;
    }

    const workReason = decisionReasonForWorkRow(row);

    if (workReason !== null && pendingAssistant !== null) {
      collapsed.set(pendingAssistant.id, workReason);
      pendingAssistant = null;
    }
  }

  const active = activeDecisionReason(pendingInteractions, nativeQuestions);

  if (
    active !== null &&
    pendingAssistant !== null &&
    pendingAssistant.createdAt <= active.askedAt
  ) {
    collapsed.set(pendingAssistant.id, active.reason);
  }

  if (absorbedProseIds && absorbedProseIds.size > 0) {
    for (const row of flat) {
      if (!isCollapsibleAssistantRow(row) || collapsed.has(row.id)) continue;

      if (absorbedProseIds instanceof Map) {
        const reason = absorbedProseIds.get(row.id);

        if (reason !== undefined) collapsed.set(row.id, reason);
      } else if (absorbedProseIds.has(row.id)) {
        collapsed.set(row.id, "prose_ask");
      }
    }
  }

  return collapsed;
}
