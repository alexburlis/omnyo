import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { ModelCache } from "./model-cache";
import {
  experimental_usePluginId,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginComposerApi,
} from "@omnyo/plugin-sdk/app";
import {
  realtimeChannel,
  realtimePayloadSchema,
  type Board,
  type CanvasMode,
  type CanvasRpcContract,
} from "../contract";

import { hasModeMention } from "./mode-mention";

const modes = new ModelCache<CanvasMode>("Canvas could not load.");

const emptyMode = { value: null, error: null };

const boards = new ModelCache<Board>("The board could not refresh. Try again.");

function useReconnect(refresh: () => void) {
  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);

  useEffect(() => {
    if (connection === "connected" && previous.current !== "connected") refresh();
    previous.current = connection;
  }, [connection, refresh]);
}

function useThreadSignal(threadId: string | null, refresh: () => void) {
  useRealtime(realtimeChannel, (payload) => {
    const event = realtimePayloadSchema.safeParse(payload);

    if (event.success && event.data.threadId === threadId) refresh();
  });
  useReconnect(refresh);
}

export function useCanvasMode(threadId: string | null) {
  const rpc = useRpc<CanvasRpcContract>();

  const entry = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        threadId === null ? () => {} : modes.subscribe(threadId, listener),
      [threadId],
    ),
    () => (threadId === null ? emptyMode : modes.read(threadId)),
  );

  const read = useCallback(async () => {
    if (threadId === null) return null;

    const value = await rpc.call(
      "mode.get",
      { threadId },
      {
        pageLoad: true,
        timeoutMs: 10_000,
        retryOnHeaderTimeout: true,
        retryOnBodyTimeout: true,
      },
    );

    const previous = modes.read(threadId).value;

    return previous !== null &&
      previous.canvas === value.canvas &&
      previous.unseen === value.unseen &&
      previous.startedBy === value.startedBy &&
      previous.movedTo === value.movedTo
      ? previous
      : value;
  }, [rpc, threadId]);

  const refresh = useCallback(() => {
    if (threadId !== null) modes.load(threadId, read, true);
  }, [read, threadId]);

  const accept = useCallback(
    (mode: CanvasMode) => {
      if (threadId === null) return;
      modes.accept(threadId, mode);

      if (!mode.canvas) boards.accept(threadId, null);
    },
    [threadId],
  );

  useEffect(() => {
    if (threadId !== null) modes.load(threadId, read);
  }, [read, threadId]);
  useEffect(() => {
    if (threadId !== null && entry.value?.canvas === false) boards.accept(threadId, null);
  }, [entry.value, threadId]);
  useThreadSignal(threadId, refresh);

  return { mode: entry.value, error: entry.error, refresh, accept };
}

export type CanvasState = "loading" | "failed" | "off" | "pending" | "on";

function stateOf(mode: CanvasMode | null, error: string | null, pending: boolean): CanvasState {
  if (mode?.canvas === true) return "on";

  if (pending) return "pending";

  if (mode !== null) return "off";

  return error !== null ? "failed" : "loading";
}

export function useCanvasState(threadId: string | null, composer: PluginComposerApi | null) {
  const pluginId = experimental_usePluginId();
  const { mode, error, refresh, accept } = useCanvasMode(threadId);

  const pending = composer !== null && hasModeMention(composer.draft.mentions, pluginId);

  return {
    state: stateOf(mode, error, pending),
    error,
    unseen: mode?.unseen === true,
    movedTo: mode?.movedTo ?? null,
    refresh,
    accept,
  };
}

export function useBoard(threadId: string) {
  const rpc = useRpc<CanvasRpcContract>();

  const entry = useSyncExternalStore(
    useCallback((listener: () => void) => boards.subscribe(threadId, listener), [threadId]),
    () => boards.read(threadId),
  );

  const read = useCallback(async () => {
    const { board } = await rpc.call("board.get", { threadId }, { pageLoad: true });
    const previous = boards.read(threadId).value;

    return board !== null &&
      previous !== null &&
      previous.threadId === board.threadId &&
      previous.revision === board.revision &&
      previous.seenRevision === board.seenRevision
      ? previous
      : board;
  }, [rpc, threadId]);

  const refresh = useCallback(() => boards.load(threadId, read, true), [read, threadId]);

  useEffect(() => boards.load(threadId, read), [read, threadId]);
  useThreadSignal(threadId, refresh);

  return { board: entry.value, error: entry.error, refresh };
}
