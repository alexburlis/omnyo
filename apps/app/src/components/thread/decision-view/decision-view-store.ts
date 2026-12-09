import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";

interface ThreadDecisionViewState {
  hosts: number;
  minimizedKeys: ReadonlySet<string>;
  expandedOptionalKey: string | null;
}

export interface DecisionViewRequestIdentity {
  key: string;
  optional: boolean;
}

export interface DecisionViewPresentation {
  hosted: boolean;
  expanded: boolean;
  minimize: () => void;
  expand: () => void;
}

const EMPTY_STATE: ThreadDecisionViewState = {
  hosts: 0,
  minimizedKeys: new Set(),
  expandedOptionalKey: null,
};

const states = new Map<string, ThreadDecisionViewState>();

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
    next.expandedOptionalKey === null
  )
    states.delete(threadId);
  else states.set(threadId, next);

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export function resetDecisionViewStoreForTests(): void {
  states.clear();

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

  return { hosted, expanded, minimize, expand };
}
