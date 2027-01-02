import type { PromptDraftState } from "@omnyo/client-core";
import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import type { PendingInteractionApprovalDecision } from "@omnyo/domain";

interface ThreadDecisionViewState {
  hosts: number;
  minimizedKeys: ReadonlySet<string>;
  expandedOptionalKey: string | null;
  errorKeys: ReadonlySet<string>;
}

export interface DecisionViewRequestIdentity {
  key: string;
  optional: boolean;
}

export interface DecisionViewPresentation {
  hosted: boolean;
  expanded: boolean;
  minimized: boolean;
  minimize: () => void;
  expand: () => void;
}

const EMPTY_STATE: ThreadDecisionViewState = {
  hosts: 0,
  minimizedKeys: new Set(),
  expandedOptionalKey: null,
  errorKeys: new Set(),
};

const states = new Map<string, ThreadDecisionViewState>();

export interface ApprovalDecisionDraft {
  selected: PendingInteractionApprovalDecision | null;
  note: PromptDraftState;
}

export interface ProseAskDecisionDraft {
  reply: PromptDraftState;
  useQuickAction: boolean;
}

const approvalDrafts = new Map<string, ApprovalDecisionDraft>();

const proseAskDrafts = new Map<string, ProseAskDecisionDraft>();

const listeners = new Set<() => void>();

function readState(threadId: string): ThreadDecisionViewState {
  return states.get(threadId) ?? EMPTY_STATE;
}

function updateState(
  threadId: string,
  update: (state: ThreadDecisionViewState) => ThreadDecisionViewState,
): void {
  const current = readState(threadId);
  const next = update(current);

  if (next === current) return;

  if (
    next.hosts === 0 &&
    next.minimizedKeys.size === 0 &&
    next.expandedOptionalKey === null &&
    next.errorKeys.size === 0
  )
    states.delete(threadId);
  else states.set(threadId, next);

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export function readApprovalDecisionDraft(
  requestKey: string,
): ApprovalDecisionDraft | undefined {
  return approvalDrafts.get(requestKey);
}

export function writeApprovalDecisionDraft(
  requestKey: string,
  draft: ApprovalDecisionDraft,
): void {
  approvalDrafts.set(requestKey, draft);
}

export function readProseAskDraft(
  requestKey: string,
): ProseAskDecisionDraft | undefined {
  return proseAskDrafts.get(requestKey);
}

export function writeProseAskDraft(
  requestKey: string,
  draft: ProseAskDecisionDraft,
): void {
  proseAskDrafts.set(requestKey, draft);
}

export function clearDecisionDraft(requestKey: string): void {
  approvalDrafts.delete(requestKey);
  proseAskDrafts.delete(requestKey);
}

export function setDecisionRequestError(
  threadId: string,
  requestKey: string,
  hasError: boolean,
): void {
  updateState(threadId, (current) => {
    const alreadyHas = current.errorKeys.has(requestKey);

    if (alreadyHas === hasError) return current;
    const errorKeys = new Set(current.errorKeys);

    if (hasError) errorKeys.add(requestKey);
    else errorKeys.delete(requestKey);

    return { ...current, errorKeys };
  });
}

export function useDecisionRequestHasError(
  threadId: string,
  requestKey: string | null,
): boolean {
  const state = useSyncExternalStore(
    subscribe,
    () => readState(threadId),
    () => readState(threadId),
  );

  return requestKey !== null && state.errorKeys.has(requestKey);
}

export function resetDecisionViewStoreForTests(): void {
  states.clear();
  approvalDrafts.clear();
  proseAskDrafts.clear();

  for (const listener of listeners) listener();
}

export function useRegisterDecisionViewHost(
  threadId: string,
  enabled: boolean,
): void {
  useLayoutEffect(() => {
    if (!enabled) return;
    updateState(threadId, (state) => ({ ...state, hosts: state.hosts + 1 }));

    return () =>
      updateState(threadId, (state) => ({
        ...state,
        hosts: Math.max(0, state.hosts - 1),
      }));
  }, [enabled, threadId]);
}

export function clearMinimizedDecisionRequests(threadId: string): void {
  updateState(threadId, (current) => {
    if (current.minimizedKeys.size === 0) return current;

    return { ...current, minimizedKeys: new Set() };
  });
}

export function expandDecisionRequest(
  threadId: string,
  request: DecisionViewRequestIdentity,
): void {
  updateState(threadId, (current) => {
    if (request.optional) {
      return current.expandedOptionalKey === request.key
        ? current
        : { ...current, expandedOptionalKey: request.key };
    }

    if (!current.minimizedKeys.has(request.key)) return current;
    const minimizedKeys = new Set(current.minimizedKeys);
    minimizedKeys.delete(request.key);

    return { ...current, minimizedKeys };
  });
}

export function useDecisionViewPresentation(
  threadId: string,
  request: DecisionViewRequestIdentity | null,
): DecisionViewPresentation {
  const state = useSyncExternalStore(
    subscribe,
    () => readState(threadId),
    () => readState(threadId),
  );

  const key = request?.key ?? null;
  const optional = request?.optional ?? false;
  const hosted = state.hosts > 0;

  const expanded =
    hosted &&
    key !== null &&
    (optional
      ? state.expandedOptionalKey === key
      : !state.minimizedKeys.has(key));

  const minimize = useCallback(() => {
    if (key === null) return;
    updateState(threadId, (current) => {
      if (optional)
        return current.expandedOptionalKey === key
          ? { ...current, expandedOptionalKey: null }
          : current;

      if (current.minimizedKeys.has(key)) return current;

      return {
        ...current,
        minimizedKeys: new Set(current.minimizedKeys).add(key),
      };
    });
  }, [key, optional, threadId]);

  const expand = useCallback(() => {
    if (key === null) return;
    expandDecisionRequest(threadId, { key, optional });
  }, [key, optional, threadId]);

  return {
    hosted,
    expanded,
    minimized: key !== null && state.minimizedKeys.has(key),
    minimize,
    expand,
  };
}
