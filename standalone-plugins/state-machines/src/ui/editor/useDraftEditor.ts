import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { assertNever } from "../../assert-never.js";
import { compileDraft } from "../../definition/draft.js";
import {
  errorFromCatch,
  newRequestId,
  type SmError,
  TRANSPORT_ERROR,
  useSmClient,
} from "../data/client.js";
import type { DraftView, EditorDraft, Problem } from "../data/contract.js";
import { useQueryStore } from "../data/query.js";
import {
  applyOperation,
  createEditorState,
  type EditOperation,
  type EditorState,
  markSaved,
  reapply,
  redo,
  undo,
} from "../graph/edit-model.js";
import {
  createDraftSyncState,
  type DraftSaveRequest,
  type DraftSyncEvent,
  syncSaveError,
  syncSaveStatus,
  transitionDraftSync,
  type SaveStatus,
} from "./draft-sync-machine.js";

export type { SaveStatus };

export interface DraftEditorController {
  state: EditorState;
  revision: number;
  baseVersionNumber: number | null;
  saveStatus: SaveStatus;
  saveError: SmError | null;
  problems: Problem[];
  serverView: DraftView;
  dispatch(operation: EditOperation): void;
  undo(): void;
  redo(): void;
  reapplyMine(): Promise<string[]>;
  loadLatest(): Promise<void>;
  flush(): Promise<boolean>;
  getRevision(): number;
}

const DEBOUNCE_MS = 600;

function toProblem(
  problem: { code: string; path: string; message: string; severity: "error" | "warning" | "info" },
  draft: EditorDraft,
): Problem {
  const stateMatch = /^\/states\/(\d+)/.exec(problem.path);
  const transitionMatch = /^\/transitions\/(\d+)/.exec(problem.path);
  const state = stateMatch?.[1] === undefined ? undefined : draft.states[Number(stateMatch[1])];

  const edge =
    transitionMatch?.[1] === undefined ? undefined : draft.transitions[Number(transitionMatch[1])];

  return {
    code: problem.code,
    path: problem.path,
    message: problem.message,
    severity: problem.severity,
    stateId: state?.id ?? null,
    transitionId: edge?.id ?? null,
  };
}

export function localProblems(draft: EditorDraft): Problem[] {
  return compileDraft(draft).problems.map((problem) => toProblem(problem, draft));
}

function buildSaveRequest(
  snapshot: EditorState,
  expectedRevision: number,
): DraftSaveRequest | null {
  if (snapshot.pending.length === 0) return null;

  return {
    id: newRequestId(),
    count: snapshot.pending.length,
    document: snapshot.draft,
    expectedRevision,
  };
}

export function useDraftEditor(initial: DraftView): DraftEditorController {
  const client = useSmClient();
  const store = useQueryStore();
  const [state, setState] = useState(() => createEditorState(initial.document));
  const [sync, setSync] = useState(() => createDraftSyncState(initial));

  const stateRef = useRef(state);
  const syncRef = useRef(sync);
  const inflight = useRef<Promise<boolean> | null>(null);
  const debounceTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);

  stateRef.current = state;

  const clearTimers = useCallback(() => {
    if (debounceTimer.current !== null) {
      window.clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }

    if (retryTimer.current !== null) {
      window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const dispatchSyncRef = useRef<(event: DraftSyncEvent) => void>(() => {});

  const runSave = useCallback(
    (request: DraftSaveRequest, epoch: number): Promise<boolean> => {
      let currentPromise: Promise<boolean> | null = null;

      const promise = (async () => {
        try {
          const view = await client.call("sm_machine_draft_save", {
            machineId: initial.machineId,
            expectedRevision: request.expectedRevision,
            document: request.document,
            requestId: request.id,
          });

          if (syncRef.current.kind === "disposed" || syncRef.current.epoch !== epoch) return false;

          const remaining = stateRef.current.pending.length > request.count;
          setState((current) => markSaved(current, view.document, request.count));
          store.set(`draft:${initial.machineId}`, view);
          dispatchSyncRef.current({
            kind: "save-succeeded",
            epoch,
            view,
            hasRemainingPending: remaining,
          });

          return true;
        } catch (caught) {
          if (syncRef.current.kind === "disposed" || syncRef.current.epoch !== epoch) return false;

          const failure = errorFromCatch(caught instanceof Error ? caught : null);

          dispatchSyncRef.current({
            kind: "save-failed",
            epoch,
            error: failure,
            isTransport: failure.code === TRANSPORT_ERROR,
          });

          return false;
        } finally {
          if (inflight.current === currentPromise) inflight.current = null;
        }
      })();

      currentPromise = promise;
      inflight.current = promise;

      return promise;
    },
    [client, initial.machineId, store],
  );

  const dispatchSync = useCallback(
    (event: DraftSyncEvent) => {
      const { state: next, effects } = transitionDraftSync(syncRef.current, event);
      syncRef.current = next;
      setSync(next);

      for (const effect of effects) {
        switch (effect.kind) {
          case "clear-timers":
            clearTimers();
            break;
          case "schedule-debounce":
            debounceTimer.current = window.setTimeout(() => {
              debounceTimer.current = null;
              dispatchSyncRef.current({
                kind: "debounce-fired",
                epoch: effect.epoch,
                request: buildSaveRequest(
                  stateRef.current,
                  syncRef.current.serverView.draftRevision,
                ),
              });
            }, DEBOUNCE_MS);
            break;
          case "schedule-retry":
            retryTimer.current = window.setTimeout(() => {
              retryTimer.current = null;
              dispatchSyncRef.current({ kind: "retry-fired", epoch: effect.epoch });
            }, effect.delayMs);
            break;
          case "start-save":
            void runSave(effect.request, effect.epoch);
            break;
          default:
            assertNever(effect);
        }
      }
    },
    [clearTimers, runSave],
  );

  dispatchSyncRef.current = dispatchSync;

  useEffect(() => {
    const active = syncRef.current.kind;

    if (active === "saved" || active === "debouncing" || active === "rejected")
      dispatchSync({ kind: "edit-changed", hasPending: state.pending.length > 0 });
  }, [dispatchSync, state]);

  useEffect(() => () => dispatchSync({ kind: "dispose" }), [dispatchSync]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (stateRef.current.pending.length > 0) event.preventDefault();
    };

    window.addEventListener("beforeunload", warn);

    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const flush = useCallback(async () => {
    if (inflight.current !== null) await inflight.current;

    if (syncRef.current.kind === "conflict" || syncRef.current.kind === "disposed") return false;

    const request = buildSaveRequest(stateRef.current, syncRef.current.serverView.draftRevision);

    if (syncRef.current.kind !== "retrying" && request === null) return true;

    dispatchSync({ kind: "flush-requested", request });

    if (inflight.current !== null) return inflight.current;

    return syncRef.current.kind === "saved";
  }, [dispatchSync]);

  const dispatch = useCallback((operation: EditOperation) => {
    setState((current) => applyOperation(current, operation));
  }, []);

  const reapplyMine = useCallback(async () => {
    dispatchSync({ kind: "reload-started" });
    const reloadEpoch = syncRef.current.epoch;

    try {
      const latest = await client.call("sm_machine_draft_get", { machineId: initial.machineId });

      if (syncRef.current.kind === "disposed" || syncRef.current.epoch !== reloadEpoch) return [];

      const result = reapply(latest.document, stateRef.current.pending);

      const nextState: EditorState = {
        draft: result.draft,
        undo: [],
        redo: [],
        pending: result.applied,
      };

      stateRef.current = nextState;
      setState(nextState);

      dispatchSync({
        kind: "reload-succeeded",
        epoch: reloadEpoch,
        view: latest,
        request: buildSaveRequest(nextState, latest.draftRevision),
      });

      return result.failed.map((operation) => operation.label);
    } catch (caught) {
      if (syncRef.current.kind !== "disposed" && syncRef.current.epoch === reloadEpoch)
        dispatchSync({
          kind: "reload-failed",
          epoch: reloadEpoch,
          error: errorFromCatch(caught instanceof Error ? caught : null),
        });

      throw caught;
    }
  }, [client, dispatchSync, initial.machineId]);

  const loadLatest = useCallback(async () => {
    dispatchSync({ kind: "reload-started" });
    const reloadEpoch = syncRef.current.epoch;

    try {
      const latest = await client.call("sm_machine_draft_get", { machineId: initial.machineId });

      if (syncRef.current.kind === "disposed" || syncRef.current.epoch !== reloadEpoch) return;

      const nextState = createEditorState(latest.document);
      stateRef.current = nextState;
      setState(nextState);
      store.set(`draft:${initial.machineId}`, latest);

      dispatchSync({
        kind: "reload-succeeded",
        epoch: reloadEpoch,
        view: latest,
        request: null,
      });
    } catch (caught) {
      if (syncRef.current.kind !== "disposed" && syncRef.current.epoch === reloadEpoch)
        dispatchSync({
          kind: "reload-failed",
          epoch: reloadEpoch,
          error: errorFromCatch(caught instanceof Error ? caught : null),
        });

      throw caught;
    }
  }, [client, dispatchSync, initial.machineId, store]);

  const getRevision = useCallback(() => syncRef.current.serverView.draftRevision, []);

  const problems = useMemo(() => localProblems(state.draft), [state.draft]);

  return {
    state,
    revision: sync.serverView.draftRevision,
    baseVersionNumber: sync.serverView.baseVersionNumber,
    saveStatus: syncSaveStatus(sync),
    saveError: syncSaveError(sync),
    problems,
    serverView: sync.serverView,
    dispatch,
    undo: () => setState((current) => undo(current)),
    redo: () => setState((current) => redo(current)),
    reapplyMine,
    loadLatest,
    flush,
    getRevision,
  };
}
