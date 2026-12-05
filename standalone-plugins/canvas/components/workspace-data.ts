import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime } from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import type { Board, HistorySummary, CanvasNode } from "../contract";
import { sourceRealtimeChannel, type NodeBinding, type SourceState } from "../source-contract";
import type { EditorActions, WorkbenchMode } from "./editor";
import { useUndoable } from "./undo";
import { boundSourceSignature } from "../lib/node-rendering";
import { useCanvasRpc } from "./access-data";

const changedSource = z.object({ threadId: z.string() });

type SourcesLoadState =
  | { kind: "idle"; threadId: string; sources: SourceState[]; loadedKey: string | null }
  | {
      kind: "loading";
      threadId: string;
      requestId: number;
      loadedKey: string;
      sources: SourceState[];
    }
  | { kind: "ready"; threadId: string; loadedKey: string; sources: SourceState[] }
  | { kind: "error"; threadId: string; loadedKey: string; sources: SourceState[]; error: string };

type HistoryLoadState =
  | { kind: "idle"; threadId: string; limit: number }
  | {
      kind: "loading";
      threadId: string;
      limit: number;
      requestId: number;
      previous: HistorySummary | null;
    }
  | { kind: "ready"; threadId: string; limit: number; summary: HistorySummary }
  | {
      kind: "error";
      threadId: string;
      limit: number;
      previous: HistorySummary | null;
      error: string;
    };

export function useWorkspaceEditor(
  threadId: string,
  board: Board | null,
  refresh: () => void,
  reference: (node: CanvasNode) => void,
  reportRender: (nodeId: string) => Promise<void>,
  workbench: WorkbenchMode | null = null,
) {
  const rpc = useCanvasRpc();
  const undoable = useUndoable(threadId);
  const activeThread = useRef(threadId);
  activeThread.current = threadId;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const historyRequest = useRef(0);
  const sourcesRequest = useRef(0);

  const [rawSources, setRawSources] = useState<SourcesLoadState>(() => ({
    kind: "idle",
    threadId,
    sources: [],
    loadedKey: null,
  }));

  const sourcesState: SourcesLoadState =
    rawSources.threadId === threadId
      ? rawSources
      : { kind: "idle", threadId, sources: [], loadedKey: null };

  if (sourcesState !== rawSources) setRawSources(sourcesState);

  const [rawHistory, setRawHistory] = useState<HistoryLoadState>(() => ({
    kind: "idle",
    threadId,
    limit: 20,
  }));

  const historyState: HistoryLoadState =
    rawHistory.threadId === threadId ? rawHistory : { kind: "idle", threadId, limit: 20 };

  if (historyState !== rawHistory) setRawHistory(historyState);

  const [rawPending, setRawPending] = useState(() => ({ threadId, count: 0 }));
  const pendingState = rawPending.threadId === threadId ? rawPending : { threadId, count: 0 };

  if (pendingState !== rawPending) setRawPending(pendingState);

  const [rawActionError, setRawActionError] = useState<{
    threadId: string;
    message: string | null;
  }>(() => ({ threadId, message: null }));

  const actionError = rawActionError.threadId === threadId ? rawActionError.message : null;

  if (rawActionError.threadId !== threadId) setRawActionError({ threadId, message: null });

  const revision = board?.revision;

  const needsSources =
    board !== null &&
    (workbench === "sources" ||
      board.nodes.some(
        (node) => node.binding != null || (node.evidence?.sourceIds.length ?? 0) > 0,
      ));

  const bound = board === null ? "" : boundSourceSignature(board.nodes);
  const loadedKey = `${threadId}:${bound}`;

  const refreshSources = useCallback(() => {
    const requestId = ++sourcesRequest.current;
    const callThreadId = threadId;

    setRawSources((current) => ({
      kind: "loading",
      threadId: callThreadId,
      requestId,
      loadedKey,
      sources: current.threadId === callThreadId ? current.sources : [],
    }));

    return rpc.call("source.list", { threadId: callThreadId }).then(
      (value) => {
        if (
          mountedRef.current &&
          activeThread.current === callThreadId &&
          requestId === sourcesRequest.current
        )
          setRawSources({
            kind: "ready",
            threadId: callThreadId,
            loadedKey,
            sources: value.sources,
          });
      },
      (reason) => {
        if (
          mountedRef.current &&
          activeThread.current === callThreadId &&
          requestId === sourcesRequest.current
        ) {
          const message = reason instanceof Error ? reason.message : "Sources could not load";

          setRawSources((current) => ({
            kind: "error",
            threadId: callThreadId,
            loadedKey,
            sources: current.threadId === callThreadId ? current.sources : [],
            error: message,
          }));
        }
      },
    );
  }, [rpc, threadId, loadedKey]);

  const historyLimitRef = useRef(historyState.limit);
  historyLimitRef.current = historyState.limit;

  const refreshHistory = useCallback(
    (limit = historyLimitRef.current) => {
      const requestId = ++historyRequest.current;
      const callThreadId = threadId;

      setRawHistory((current) => {
        const previous =
          current.threadId !== callThreadId
            ? null
            : current.kind === "ready"
              ? current.summary
              : current.kind === "loading" || current.kind === "error"
                ? current.previous
                : null;

        return {
          kind: "loading",
          threadId: callThreadId,
          limit,
          requestId,
          previous,
        };
      });

      return rpc.call("board.historySummary", { threadId: callThreadId, limit, offset: 0 }).then(
        (value) => {
          if (
            !mountedRef.current ||
            activeThread.current !== callThreadId ||
            requestId !== historyRequest.current
          )
            return;

          setRawHistory({
            kind: "ready",
            threadId: callThreadId,
            limit,
            summary: value,
          });
        },
        (reason) => {
          if (
            !mountedRef.current ||
            activeThread.current !== callThreadId ||
            requestId !== historyRequest.current
          )
            return;
          const message = reason instanceof Error ? reason.message : "History could not load";

          setRawHistory((current) => {
            const previous =
              current.threadId !== callThreadId
                ? null
                : current.kind === "ready"
                  ? current.summary
                  : current.kind === "loading" || current.kind === "error"
                    ? current.previous
                    : null;

            return {
              kind: "error",
              threadId: callThreadId,
              limit,
              previous,
              error: message,
            };
          });
        },
      );
    },
    [rpc, threadId],
  );

  const readHistory = useCallback(
    (changeId: string) => rpc.call("board.historyDetail", { threadId, changeId }),
    [rpc, threadId],
  );

  const loadHistory = useCallback(
    () => refreshHistory(Math.min(200, historyLimitRef.current + 20)),
    [refreshHistory],
  );

  useEffect(() => {
    return () => {
      historyRequest.current += 1;
      sourcesRequest.current += 1;
    };
  }, [threadId]);

  useEffect(() => {
    if (revision !== undefined) void refreshHistory();
  }, [revision, refreshHistory]);

  useEffect(() => {
    if (needsSources) void refreshSources();
  }, [needsSources, refreshSources]);

  useRealtime(sourceRealtimeChannel, (payload) => {
    const event = changedSource.safeParse(payload);

    if (needsSources && event.success && event.data.threadId === threadId) void refreshSources();
  });

  const run = useCallback(
    async <T>(action: () => Promise<T>, data = false) => {
      const runThreadId = threadId;
      setRawPending((current) =>
        current.threadId === runThreadId
          ? { threadId: runThreadId, count: current.count + 1 }
          : { threadId: runThreadId, count: 1 },
      );

      try {
        await action();

        if (data) void refreshSources();
        else refresh();
      } catch (reason) {
        throw reason instanceof Error ? reason : new Error("Canvas could not save this change");
      } finally {
        if (mountedRef.current)
          setRawPending((current) =>
            current.threadId === runThreadId
              ? { threadId: runThreadId, count: Math.max(0, current.count - 1) }
              : current,
          );
      }
    },
    [threadId, refresh, refreshSources],
  );

  const sources = sourcesState.sources;

  const addModule = useCallback(
    async (binding: NodeBinding) => {
      const source = sources.find((entry) => entry.source.definition.id === binding.sourceId);
      await run(async () =>
        undoable(
          `Add ${source?.source.definition.title ?? binding.sourceId}`,
          await rpc.call("node.add", {
            threadId,
            nodes: [
              {
                kind: "html",
                html: "",
                title: source?.source.definition.title ?? binding.sourceId,
                width: 720,
                section: "Live data",
                binding,
              },
            ],
          }),
        ),
      );
    },
    [rpc, threadId, run, sources, undoable],
  );

  const actions: EditorActions = {
    readHistory,
    loadHistory,
    refreshHistory: () => refreshHistory(),
    inspect: (id) => rpc.call("node.inspect", { threadId, id }),
    edit: (input) =>
      run(async () =>
        undoable(input.label ?? "Edit module", await rpc.call("node.edit", { threadId, ...input })),
      ),
    verify: async (id) => {
      await reportRender(id);

      return rpc.call("node.verify", { threadId, id });
    },
    undo: (changeId) =>
      run(() =>
        rpc.call("board.undo", changeId === undefined ? { threadId } : { threadId, changeId }),
      ),
    redo: (changeId) =>
      run(() =>
        rpc.call("board.redo", changeId === undefined ? { threadId } : { threadId, changeId }),
      ),
    duplicate: (id) =>
      run(async () =>
        undoable(
          `Duplicate ${titleOf(board, id)}`,
          await rpc.call("node.duplicate", { threadId, id }),
        ),
      ),
    compose: (composition, label = "Arrange the board") =>
      run(async () =>
        undoable(
          label,
          await rpc.call("board.compose", {
            threadId,
            composition,
            expectedRevision: board?.revision,
          }),
        ),
      ),
    reference,
    pin: (node) =>
      run(async () =>
        undoable(
          `${node.pinned ? "Unpin" : "Pin"} ${node.title ?? node.id}`,
          await rpc.call("node.pin", { threadId, id: node.id, pinned: !node.pinned }),
        ),
      ),
    hide: (node) =>
      run(async () =>
        undoable(
          `Hide ${node.title ?? node.id}`,
          await rpc.call("node.archive", { threadId, id: node.id }),
        ),
      ),
    move: (id, position) =>
      run(async () =>
        undoable(
          `${position === null ? "Reset position of" : "Move"} ${titleOf(board, id)}`,
          await rpc.call("node.move", { threadId, id, position }),
        ),
      ),
    resetPosition: (node) =>
      run(async () =>
        undoable(
          `Reset position of ${node.title ?? node.id}`,
          await rpc.call("node.move", { threadId, id: node.id, position: null }),
        ),
      ),
    saveSource: (source) => run(() => rpc.call("source.put", { threadId, source }), true),
    refreshSource: (id) => run(() => rpc.call("source.refresh", { threadId, id }), true),
    pauseSource: (id, paused) =>
      run(() => rpc.call("source.pause", { threadId, id, paused }), true),
    pushDataset: (input) => run(() => rpc.call("source.push", { threadId, ...input }), true),
    addModule,
  };

  const history =
    historyState.kind === "ready"
      ? historyState.summary
      : historyState.kind === "loading" || historyState.kind === "error"
        ? historyState.previous
        : null;

  const historyError = historyState.kind === "error" ? historyState.error : null;
  const sourcesError = sourcesState.kind === "error" ? sourcesState.error : null;

  const clearError = useCallback(() => {
    setRawActionError({ threadId, message: null });
    setRawSources((current) =>
      current.threadId === threadId && current.kind === "error"
        ? {
            kind: "ready",
            threadId: current.threadId,
            loadedKey: current.loadedKey,
            sources: current.sources,
          }
        : current,
    );
    setRawHistory((current) =>
      current.threadId === threadId && current.kind === "error"
        ? current.previous === null
          ? { kind: "idle", threadId: current.threadId, limit: current.limit }
          : {
              kind: "ready",
              threadId: current.threadId,
              limit: current.limit,
              summary: current.previous,
            }
        : current,
    );
  }, [threadId]);

  return {
    sources,
    sourcesLoaded:
      bound === "" ||
      ((sourcesState.kind === "ready" || sourcesState.kind === "error") &&
        sourcesState.loadedKey === loadedKey),
    history,
    historyError,
    error: actionError ?? sourcesError ?? historyError,
    clearError,
    busy: pendingState.count > 0,
    actions,
    refreshSources,
  };
}

function titleOf(board: Board | null, id: string) {
  return board?.nodes.find((node) => node.id === id)?.title ?? id;
}
