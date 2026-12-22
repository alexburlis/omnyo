import { useSyncExternalStore } from "react";

export type DecisionPane =
  | { kind: "card" }
  | { kind: "queue" }
  | { kind: "source"; target: string };

export interface DecisionSelectionState {
  selectedId: string | null;
  pane: "card" | "queue" | "source";
  sourceTarget: string | null;
}

const INITIAL_STATE: DecisionSelectionState = {
  selectedId: null,
  pane: "card",
  sourceTarget: null,
};

let current: DecisionSelectionState = INITIAL_STATE;

const listeners = new Set<() => void>();

function emit(next: DecisionSelectionState) {
  if (
    current.selectedId === next.selectedId &&
    current.pane === next.pane &&
    current.sourceTarget === next.sourceTarget
  ) {
    return;
  }

  current = next;

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): DecisionSelectionState {
  return current;
}

export function selectDecisionThread(threadId: string | null) {
  emit({ selectedId: threadId, pane: "card", sourceTarget: null });
}

export function setDecisionPane(pane: "card" | "queue" | { kind: "source"; target: string }) {
  if (pane === "card" || pane === "queue") {
    emit({ ...current, pane, sourceTarget: null });

    return;
  }

  emit({ ...current, pane: "source", sourceTarget: pane.target });
}

export function resetDecisionSelection() {
  emit(INITIAL_STATE);
}

export function getDecisionSelection(): DecisionSelectionState {
  return current;
}

export function useDecisionSelection(): DecisionSelectionState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
