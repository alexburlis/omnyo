import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  experimental_usePluginId,
  experimental_useThreadBootstrapData,
  type ExperimentalThreadBootstrapData,
  UrlLink,
  useComposer,
  useComposers,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginThreadHeaderActionProps,
} from "@omnyo/plugin-sdk/app";
import {
  rpcContract,
  serversRealtimeChannel,
  serversRealtimePayloadSchema,
  type DevServerRow,
  type DevServerShelf,
  type GlanceRpcContract,
} from "../contract";
import { Button, buttonVariants } from "@omnyo/shared-ui/button";
import { StatusDot, StatusList, StatusRow, type StatusTone } from "@omnyo/shared-ui/status-row";
import type { ResourceOverflowMenuItem } from "@omnyo/shared-ui/resource-list";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";

export const devServersPopupId = "dev-servers";

type ServerState = DevServerRow["status"]["state"];

const statusLabels: Record<ServerState, string> = {
  online: "Running",
  stopped: "Stopped",
  starting: "Starting…",
  conflict: "Port in use",
  error: "Error",
  unknown: "Status unknown",
  "host-offline": "Computer offline",
};

const statusTones: Record<ServerState, StatusTone> = {
  online: "active",
  stopped: "neutral",
  starting: "pending",
  conflict: "warning",
  error: "error",
  unknown: "neutral",
  "host-offline": "warning",
};

function relativeAge(timestamp: number): string {
  const minutes = Math.floor(Math.max(0, Date.now() - timestamp) / 60000);

  if (minutes < 1) return "just now";

  if (minutes < 60) return `${minutes} min ago`;

  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;

  return `${Math.floor(minutes / 1440)} d ago`;
}

function serverHistory(row: DevServerRow, recent: boolean): string | null {
  if (!recent) return null;

  return row.lastObservedOnlineAt === null
    ? "Not seen running yet"
    : `Last seen running ${relativeAge(row.lastObservedOnlineAt)}`;
}

interface ServerGuidance {
  error: string | null;
  hint: string | null;
}

function serverGuidance(state: ServerState, detail: string | null, fresh: boolean): ServerGuidance {
  const shown = fresh ? detail : null;

  switch (state) {
    case "error":
      return { error: null, hint: null };
    case "stopped":
      return { error: null, hint: shown };
    case "conflict":
      return { error: shown, hint: null };
    case "host-offline":
      return { error: null, hint: shown };
    case "unknown":
      return { error: null, hint: shown };
    case "online":
    case "starting":
      return { error: null, hint: null };
  }
}

interface ServerView {
  state: ServerState;
  endpoint: string;
  short: string;
  detail: string | null;
  guidance: ServerGuidance;
}

function serverView(row: DevServerRow, fresh: boolean, restarting: boolean): ServerView {
  const state: ServerState = restarting ? "starting" : fresh ? row.status.state : "unknown";
  const label = new URL(row.preview.url);

  if (label.hostname === "127.0.0.1") label.hostname = "localhost";

  return {
    state,
    endpoint: `${label.host}${label.pathname === "/" ? "" : label.pathname}${label.search}${label.hash}`,
    short: label.host,
    detail: fresh ? row.status.detail : null,
    guidance: serverGuidance(state, row.status.detail, fresh),
  };
}

const chipClass =
  "inline-flex h-7 min-w-0 max-w-60 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const splitChipButtonClass =
  "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-l-md pl-2 pr-1 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const splitChipOpenClass =
  "inline-flex h-7 shrink-0 items-center justify-center rounded-r-md pl-1 pr-2 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

function ServerChip({
  row,
  view,
  showDetails,
}: {
  row: DevServerRow;
  view: ServerView;
  showDetails: () => void;
}) {
  const { state, endpoint, short } = view;
  const title = `${endpoint} · ${statusLabels[state]} on ${row.preview.hostName}`;

  if (state === "online")
    return (
      <div className="inline-flex h-7 min-w-0 max-w-60 items-center">
        <button
          type="button"
          className={splitChipButtonClass}
          aria-label={`${endpoint}, ${statusLabels[state]}. Show dev servers`}
          title={title}
          onClick={showDetails}
        >
          <StatusDot tone={statusTones[state]} />
          <span className="min-w-0 truncate tabular-nums">{short}</span>
        </button>
        <UrlLink
          href={new URL(row.preview.remoteUrl, window.location.href).href}
          className={splitChipOpenClass}
          aria-label={`Open ${endpoint}`}
          title={`Open ${endpoint}`}
        >
          <Icon name="ArrowUpRight" className="size-3.5 shrink-0" aria-hidden="true" />
        </UrlLink>
      </div>
    );

  return (
    <button
      type="button"
      className={chipClass}
      aria-label={`${endpoint}, ${statusLabels[state]}. Show dev servers`}
      title={title}
      onClick={showDetails}
    >
      <StatusDot tone={statusTones[state]} />
      <span className="min-w-0 truncate tabular-nums">{short}</span>
      <span className="shrink-0">{statusLabels[state]}</span>
    </button>
  );
}

function ServerRow({
  row,
  view,
  recent,
  restart,
}: {
  row: DevServerRow;
  view: ServerView;
  recent: boolean;
  restart: () => void;
}) {
  const navigate = experimental_useAppNavigate();
  const { state, endpoint, guidance } = view;
  const canRestart = state === "online" || state === "stopped" || state === "error";
  const history = serverHistory(row, recent);
  const remoteHref = new URL(row.preview.remoteUrl, window.location.href).href;

  const openLink =
    state === "online" ? (
      <UrlLink
        href={remoteHref}
        className={buttonVariants({ variant: "soft", size: "xs" })}
        aria-label={`Open ${endpoint}`}
      >
        Open
        <Icon name="ArrowUpRight" className="size-3.5" aria-hidden="true" />
      </UrlLink>
    ) : null;

  const restartButton =
    canRestart || state === "starting" ? (
      <Button
        variant="soft"
        size="xs"
        disabled={!canRestart}
        aria-busy={state === "starting"}
        aria-label={`Restart ${endpoint}`}
        onClick={restart}
      >
        {state === "starting" ? (
          <Icon name="Spinner" className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
        ) : (
          <Icon name="RotateCcw" className="size-3.5" aria-hidden="true" />
        )}
        {state === "starting" ? "Starting…" : "Restart"}
      </Button>
    ) : null;

  const actions =
    openLink !== null || restartButton !== null ? (
      <div className="flex shrink-0 items-center gap-1">
        {openLink}
        {restartButton}
      </div>
    ) : undefined;

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    ...(state === "online"
      ? [
          {
            label: "Open",
            icon: "ArrowUpRight" as const,
            onSelect: () => navigate.openUrl(remoteHref),
          },
        ]
      : []),
    ...(canRestart
      ? [
          {
            label: "Restart",
            icon: "RotateCcw" as const,
            onSelect: restart,
          },
        ]
      : []),
    {
      label: "Copy URL",
      icon: "Copy",
      onSelect: () => void experimental_copyToClipboard({ text: row.preview.url }),
    },
  ];

  return (
    <StatusRow
      tone={statusTones[state]}
      title={<span title={row.preview.url}>{endpoint}</span>}
      status={
        state === "error" ? (
          <span title={view.detail ?? undefined}>An error occurred</span>
        ) : (
          statusLabels[state]
        )
      }
      meta={[row.preview.hostName, history]}
      error={guidance.error ?? undefined}
      detail={guidance.hint ?? undefined}
      actions={actions}
      contextMenuLabel={endpoint}
      contextMenuItems={contextMenuItems}
    />
  );
}

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

type DevServersData =
  | { kind: "empty" }
  | { kind: "fresh"; shelf: DevServerShelf; expiresAt: number }
  | { kind: "stale"; shelf: DevServerShelf; error: string | null }
  | { kind: "failed"; error: string };

type PollPhase =
  | { kind: "stopped" }
  | { kind: "fetching"; generation: number }
  | { kind: "waiting"; generation: number; timer: ReturnType<typeof setTimeout> };

interface DevServersViewState {
  data: DevServersData;
  restarts: ReadonlyMap<string, string>;
}

type DevServersEvent =
  | { type: "RESUME_STALE" }
  | { type: "BOOTSTRAP_HYDRATED"; shelf: DevServerShelf }
  | { type: "REALTIME_UPDATED"; shelf: DevServerShelf }
  | { type: "FETCH_SUCCEEDED"; shelf: DevServerShelf }
  | { type: "FETCH_FAILED"; error: string }
  | { type: "EXPIRED" }
  | { type: "RESTART_STARTED"; previewId: string; requestId: string }
  | { type: "RESTART_SUCCEEDED"; previewId: string; shelf: DevServerShelf }
  | { type: "RESTART_FAILED"; previewId: string; error: string };

const MAX_RETAINED_SHELVES = 64;

const retainedShelves = new Map<string, DevServerShelf>();

const shelfListeners = new Map<string, Set<(shelf: DevServerShelf) => void>>();

function shelfRows(shelf: DevServerShelf): DevServerRow[] {
  return [...shelf.active, ...(shelf.recent === null ? [] : [shelf.recent])];
}

function shelfCacheKey(pluginId: string, threadId: string): string {
  return `${pluginId}:${threadId}`;
}

function hasShelfRows(shelf: DevServerShelf): boolean {
  return shelf.active.length > 0 || shelf.recent !== null;
}

function newestCheckedAt(shelf: DevServerShelf): number {
  const rows = shelfRows(shelf);

  return rows.length === 0 ? 0 : Math.max(...rows.map((row) => row.status.checkedAt));
}

function preferNewerShelf(
  first: DevServerShelf | null,
  second: DevServerShelf | null,
): DevServerShelf | null {
  if (first === null) return second;

  if (second === null) return first;

  return newestCheckedAt(second) > newestCheckedAt(first) ? second : first;
}

function rememberRetainedShelf(
  pluginId: string,
  threadId: string,
  shelf: DevServerShelf,
  notify = true,
): void {
  const key = shelfCacheKey(pluginId, threadId);

  if (!hasShelfRows(shelf)) {
    retainedShelves.delete(key);
  } else {
    retainedShelves.delete(key);
    retainedShelves.set(key, shelf);

    if (retainedShelves.size > MAX_RETAINED_SHELVES) {
      const oldest = retainedShelves.keys().next().value;

      if (oldest !== undefined) retainedShelves.delete(oldest);
    }
  }

  if (!notify) return;

  const listeners = shelfListeners.get(key);

  if (listeners === undefined) return;

  for (const listener of Array.from(listeners)) listener(shelf);
}

function subscribeRetainedShelf(
  pluginId: string,
  threadId: string,
  listener: (shelf: DevServerShelf) => void,
): () => void {
  const key = shelfCacheKey(pluginId, threadId);
  let listeners = shelfListeners.get(key);

  if (listeners === undefined) {
    listeners = new Set();
    shelfListeners.set(key, listeners);
  }

  listeners.add(listener);

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) shelfListeners.delete(key);
  };
}

export function resetDevServersCacheForTests(): void {
  retainedShelves.clear();
  shelfListeners.clear();
}

function parseBootstrapShelf(bootstrap: ExperimentalThreadBootstrapData): DevServerShelf | null {
  if (bootstrap.status !== "ready") return null;

  const parsed = rpcContract["servers.read"].output.safeParse(bootstrap.result);

  return parsed.success ? parsed.data : null;
}

function stateFromShelf(shelf: DevServerShelf | null): DevServersData {
  if (shelf === null) return { kind: "empty" };

  const rows = shelfRows(shelf);

  if (rows.length === 0) return { kind: "empty" };

  const expiresAt = Math.min(...rows.map((row) => row.status.checkedAt)) + 15000;

  if (expiresAt > Date.now()) return { kind: "fresh", shelf, expiresAt };

  return { kind: "stale", shelf, error: null };
}

function freshData(shelf: DevServerShelf): DevServersData {
  const rows = shelfRows(shelf);

  if (rows.length === 0) return { kind: "empty" };

  return {
    kind: "fresh",
    shelf,
    expiresAt: Math.min(...rows.map((row) => row.status.checkedAt)) + 15000,
  };
}

function staleOrFailed(data: DevServersData, error: string): DevServersData {
  if (data.kind === "fresh" || data.kind === "stale")
    return { kind: "stale", shelf: data.shelf, error };

  return { kind: "failed", error };
}

function devServersReducer(
  state: DevServersViewState,
  event: DevServersEvent,
): DevServersViewState {
  switch (event.type) {
    case "RESUME_STALE":
      return state.data.kind === "fresh"
        ? { ...state, data: { kind: "stale", shelf: state.data.shelf, error: null } }
        : state;
    case "BOOTSTRAP_HYDRATED": {
      if (state.data.kind === "empty") return { ...state, data: stateFromShelf(event.shelf) };

      if (
        (state.data.kind === "fresh" || state.data.kind === "stale") &&
        hasShelfRows(event.shelf) &&
        newestCheckedAt(event.shelf) > newestCheckedAt(state.data.shelf)
      ) {
        return { ...state, data: stateFromShelf(event.shelf) };
      }

      return state;
    }

    case "REALTIME_UPDATED":
      return { ...state, data: stateFromShelf(event.shelf) };
    case "FETCH_SUCCEEDED":
      return { ...state, data: freshData(event.shelf) };
    case "FETCH_FAILED":
      return { ...state, data: staleOrFailed(state.data, event.error) };
    case "EXPIRED":
      return state.data.kind === "fresh"
        ? {
            ...state,
            data: {
              kind: "stale",
              shelf: state.data.shelf,
              error: "Server status expired. Retry to check it.",
            },
          }
        : state;
    case "RESTART_STARTED": {
      const restarts = new Map(state.restarts);
      restarts.set(event.previewId, event.requestId);

      return { ...state, restarts };
    }

    case "RESTART_SUCCEEDED": {
      const restarts = new Map(state.restarts);
      restarts.delete(event.previewId);

      return { data: freshData(event.shelf), restarts };
    }

    case "RESTART_FAILED": {
      const restarts = new Map(state.restarts);
      restarts.delete(event.previewId);

      return { data: staleOrFailed(state.data, event.error), restarts };
    }

    default:
      return assertNever(event);
  }
}

function useDevServers(threadId: string) {
  const rpc = useRpc<GlanceRpcContract>();
  const pluginId = experimental_usePluginId();
  const connection = useRealtimeConnectionState();
  const bootstrap = experimental_useThreadBootstrapData(threadId, "servers.read");
  const bootstrapShelf = parseBootstrapShelf(bootstrap);
  const bootstrapIsCurrent = bootstrap.status === "ready" && bootstrap.current;
  const bootstrapCurrentRef = useRef(bootstrapIsCurrent);
  bootstrapCurrentRef.current = bootstrapIsCurrent;
  const bootstrapShelfRef = useRef<DevServerShelf | null>(bootstrapShelf);
  bootstrapShelfRef.current = bootstrapShelf;

  const [state, dispatch] = useReducer(
    devServersReducer,
    preferNewerShelf(
      retainedShelves.get(shelfCacheKey(pluginId, threadId)) ?? null,
      bootstrapShelf,
    ),
    (initialShelf): DevServersViewState => ({
      data: stateFromShelf(initialShelf),
      restarts: new Map(),
    }),
  );

  const pendingRef = useRef(new Map<string, string>());
  const pollRef = useRef<PollPhase>({ kind: "stopped" });
  const pollGenerationRef = useRef(0);
  const mountedRef = useRef(false);
  const previousConnectionRef = useRef(connection);

  const shelf =
    state.data.kind === "fresh" || state.data.kind === "stale" ? state.data.shelf : null;

  const latestShelfRef = useRef<DevServerShelf | null>(shelf);
  latestShelfRef.current = shelf;

  useEffect(() => {
    if (bootstrapShelf === null) return;

    const existing = retainedShelves.get(shelfCacheKey(pluginId, threadId));

    if (existing === undefined || newestCheckedAt(bootstrapShelf) >= newestCheckedAt(existing)) {
      rememberRetainedShelf(pluginId, threadId, bootstrapShelf, false);
    }

    dispatch({ type: "BOOTSTRAP_HYDRATED", shelf: bootstrapShelf });
  }, [bootstrapShelf, pluginId, threadId]);

  useEffect(
    () =>
      subscribeRetainedShelf(pluginId, threadId, (nextShelf) => {
        if (pendingRef.current.size > 0 || nextShelf === latestShelfRef.current) return;

        if (
          latestShelfRef.current !== null &&
          hasShelfRows(nextShelf) &&
          newestCheckedAt(nextShelf) < newestCheckedAt(latestShelfRef.current)
        ) {
          return;
        }

        latestShelfRef.current = nextShelf;
        dispatch({ type: "REALTIME_UPDATED", shelf: nextShelf });
      }),
    [pluginId, threadId],
  );

  useRealtime(serversRealtimeChannel, (payload) => {
    const parsed = serversRealtimePayloadSchema.safeParse(payload);

    if (!parsed.success) return;

    if (parsed.data.threadId !== threadId || pendingRef.current.size > 0) {
      rememberRetainedShelf(pluginId, parsed.data.threadId, parsed.data.shelf);

      return;
    }

    latestShelfRef.current = parsed.data.shelf;
    rememberRetainedShelf(pluginId, parsed.data.threadId, parsed.data.shelf);
    dispatch({ type: "REALTIME_UPDATED", shelf: parsed.data.shelf });
  });

  const stopPoll = useCallback(() => {
    if (pollRef.current.kind === "waiting") clearTimeout(pollRef.current.timer);
    pollRef.current = { kind: "stopped" };
    pollGenerationRef.current += 1;
  }, []);

  const scheduleNext = useCallback((generation: number, poll: (gen: number) => Promise<void>) => {
    if (!mountedRef.current || document.hidden || generation !== pollGenerationRef.current) {
      pollRef.current = { kind: "stopped" };

      return;
    }

    const currentRows = latestShelfRef.current === null ? [] : shelfRows(latestShelfRef.current);

    const starting = currentRows.some((row) => row.status.state === "starting");

    const oldestCheckedAt =
      currentRows.length === 0 ? null : Math.min(...currentRows.map((row) => row.status.checkedAt));

    const remainingMs = oldestCheckedAt === null ? null : oldestCheckedAt + 15000 - Date.now();

    const delay = starting
      ? 1000
      : remainingMs !== null && remainingMs > 0
        ? Math.max(1000, Math.min(10000, remainingMs - 3000))
        : 10000;

    const timer = setTimeout(() => void poll(generation), delay);
    pollRef.current = { kind: "waiting", generation, timer };
  }, []);

  const runPoll = useCallback(
    async (generation: number) => {
      if (!mountedRef.current || document.hidden || generation !== pollGenerationRef.current) {
        pollRef.current = { kind: "stopped" };

        return;
      }

      if (pendingRef.current.size > 0) {
        scheduleNext(generation, runPoll);

        return;
      }

      pollRef.current = { kind: "fetching", generation };

      try {
        const result = await rpc.call("servers.read", { threadId });

        if (!mountedRef.current || generation !== pollGenerationRef.current) {
          rememberRetainedShelf(pluginId, threadId, result);

          return;
        }

        latestShelfRef.current = result;
        rememberRetainedShelf(pluginId, threadId, result);
        dispatch({ type: "FETCH_SUCCEEDED", shelf: result });
      } catch {
        if (!mountedRef.current || generation !== pollGenerationRef.current) return;
        dispatch({ type: "FETCH_FAILED", error: "Could not check dev servers." });
      } finally {
        if (mountedRef.current && generation === pollGenerationRef.current)
          scheduleNext(generation, runPoll);
      }
    },
    [pluginId, rpc, scheduleNext, threadId],
  );

  const refresh = useCallback(async () => {
    if (document.hidden || pendingRef.current.size > 0) return;
    stopPoll();
    const generation = pollGenerationRef.current;
    await runPoll(generation);
  }, [runPoll, stopPoll]);

  useEffect(() => {
    mountedRef.current = true;

    const resume = () => {
      dispatch({ type: "RESUME_STALE" });
      stopPoll();

      if (!document.hidden) void runPoll(pollGenerationRef.current);
    };

    stopPoll();

    if (!document.hidden) {
      const currentShelf = latestShelfRef.current;
      const currentRows = currentShelf === null ? [] : shelfRows(currentShelf);

      const skipInitialPoll =
        bootstrapCurrentRef.current &&
        (currentRows.length === 0
          ? bootstrapShelfRef.current !== null
          : stateFromShelf(currentShelf).kind === "fresh");

      if (skipInitialPoll) {
        scheduleNext(pollGenerationRef.current, runPoll);
      } else {
        void runPoll(pollGenerationRef.current);
      }
    }

    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);

    return () => {
      mountedRef.current = false;
      stopPoll();
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [runPoll, scheduleNext, stopPoll]);

  useEffect(() => {
    const previous = previousConnectionRef.current;
    previousConnectionRef.current = connection;

    if (previous !== "connected" && connection === "connected") void refresh();
  }, [connection, refresh]);

  const freshExpiresAt = state.data.kind === "fresh" ? state.data.expiresAt : null;

  useEffect(() => {
    if (freshExpiresAt === null) return;

    const timer = setTimeout(
      () => dispatch({ type: "EXPIRED" }),
      Math.max(0, freshExpiresAt - Date.now()),
    );

    return () => clearTimeout(timer);
  }, [freshExpiresAt]);

  const restart = async (previewId: string, force = false) => {
    if (pendingRef.current.has(previewId)) return;
    const requestId = crypto.randomUUID();
    pendingRef.current.set(previewId, requestId);
    stopPoll();
    dispatch({ type: "RESTART_STARTED", previewId, requestId });

    try {
      const result = await rpc.call(
        "servers.restart",
        force
          ? { threadId, previewId, requestId, force: true }
          : { threadId, previewId, requestId },
      );

      if (!mountedRef.current) {
        rememberRetainedShelf(pluginId, threadId, result);

        return;
      }

      latestShelfRef.current = result;
      rememberRetainedShelf(pluginId, threadId, result);
      dispatch({ type: "RESTART_SUCCEEDED", previewId, shelf: result });
    } catch {
      if (!mountedRef.current) return;
      dispatch({
        type: "RESTART_FAILED",
        previewId,
        error: "Could not start the dev server. Retry checks its current state.",
      });
    } finally {
      pendingRef.current.delete(previewId);

      if (mountedRef.current && pendingRef.current.size === 0)
        scheduleNext(pollGenerationRef.current, runPoll);
    }
  };

  const rows = shelf === null ? [] : shelfRows(shelf);
  const fresh = state.data.kind === "fresh";

  const error =
    state.data.kind === "stale" || state.data.kind === "failed" ? state.data.error : null;

  return { shelf, rows, fresh, error, restarting: state.restarts, restart, refresh };
}

function useServerViews(threadId: string) {
  const servers = useDevServers(threadId);

  return {
    ...servers,
    views: servers.rows.map((row) => ({
      row,
      view: serverView(
        row,
        servers.fresh && Date.now() - row.status.checkedAt < 15000,
        servers.restarting.has(row.preview.id),
      ),
    })),
  };
}

export function DevServers({ threadId }: { threadId: string }) {
  const { shelf, views, error, restart, refresh } = useServerViews(threadId);

  return (
    <section aria-label="Dev servers" className="w-full min-w-0 max-w-full p-4">
      <div className="mb-3">
        <h3 className="text-sm font-semibold">Dev servers</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Previews this chat started or uses. Open or restart a running server, or restart one that
          stopped.
        </p>
      </div>
      {views.length === 0 && error === null ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          This chat hasn't started a dev server yet.
        </p>
      ) : null}
      {views.length === 0 ? null : (
        <StatusList label="Dev servers">
          {views.map(({ row, view }) => (
            <ServerRow
              key={row.preview.id}
              row={row}
              view={view}
              recent={row.preview.id === shelf?.recent?.preview.id}
              restart={() => void restart(row.preview.id, view.state === "online")}
            />
          ))}
        </StatusList>
      )}
      {error !== null ? (
        <div
          className="mt-1.5 flex min-h-8 items-center gap-2 rounded-lg bg-surface-recessed py-1 pr-1 pl-2.5 text-xs text-muted-foreground"
          role="status"
        >
          <Icon name="AlertCircle" className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{error}</span>
          <Button variant="soft" size="xs" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      ) : null}
    </section>
  );
}

const MAX_SERVER_CHIPS = 2;

function DevServerChips({ threadId, showDetails }: { threadId: string; showDetails: () => void }) {
  const { views, error } = useServerViews(threadId);

  if (views.length === 0 && error === null) return null;

  const running = views.filter(({ view }) => view.state === "online").length;

  return (
    <section aria-label="Dev servers" className="flex min-w-0 items-center">
      {error !== null || views.length > MAX_SERVER_CHIPS ? (
        <button
          type="button"
          className={chipClass}
          aria-label={
            error !== null
              ? `${error} Show dev servers`
              : `${running} of ${views.length} dev servers running. Show dev servers`
          }
          onClick={showDetails}
        >
          <StatusDot
            tone={error !== null ? "warning" : running === views.length ? "active" : "neutral"}
          />
          <span className="min-w-0 truncate">
            {error !== null ? "Dev servers" : `${views.length} servers`}
          </span>
        </button>
      ) : (
        views.map(({ row, view }) => (
          <ServerChip key={row.preview.id} row={row} view={view} showDetails={showDetails} />
        ))
      )}
    </section>
  );
}

export function ComposerDevServers() {
  const composer = useComposer();
  const compact = useIsCompactViewport();

  return !compact && composer.scope.kind === "thread" ? (
    <DevServerChips
      key={composer.scope.threadId}
      threadId={composer.scope.threadId}
      showDetails={() => composer.experimental_openPopup(devServersPopupId)}
    />
  ) : null;
}

export function DevServersIndexSync() {
  const rpc = useRpc<GlanceRpcContract>();
  const pluginId = experimental_usePluginId();
  const connection = useRealtimeConnectionState();
  const previousConnectionRef = useRef(connection);
  const mountedRef = useRef(true);

  const sync = useCallback(() => {
    void rpc.call("servers.index", null).then(
      (result) => {
        if (!mountedRef.current) return;

        for (let index = result.shelves.length - 1; index >= 0; index -= 1) {
          const entry = result.shelves[index];

          if (entry === undefined) continue;

          const existing = retainedShelves.get(shelfCacheKey(pluginId, entry.threadId));

          if (existing === undefined || newestCheckedAt(entry.shelf) >= newestCheckedAt(existing)) {
            rememberRetainedShelf(pluginId, entry.threadId, entry.shelf);
          }
        }
      },
      () => {},
    );
  }, [pluginId, rpc]);

  useEffect(() => {
    mountedRef.current = true;
    sync();

    return () => {
      mountedRef.current = false;
    };
  }, [sync]);

  useEffect(() => {
    const previous = previousConnectionRef.current;
    previousConnectionRef.current = connection;

    if (previous !== "connected" && connection === "connected") sync();
  }, [connection, sync]);

  useRealtime(serversRealtimeChannel, (payload) => {
    const parsed = serversRealtimePayloadSchema.safeParse(payload);

    if (parsed.success) rememberRetainedShelf(pluginId, parsed.data.threadId, parsed.data.shelf);
  });

  return null;
}

export function DevServersPopup() {
  const composer = useComposer();

  return composer.scope.kind === "thread" ? (
    <DevServers key={composer.scope.threadId} threadId={composer.scope.threadId} />
  ) : null;
}

function ServerHeader({ threadId }: { threadId: string }) {
  const { rows, fresh, error } = useDevServers(threadId);
  const [openFailed, setOpenFailed] = useState(false);

  const composer = useComposers().find(
    (entry) => entry.scope.kind === "thread" && entry.scope.threadId === threadId,
  );

  if (rows.length === 0 && error === null) return null;
  const current = fresh && rows.every((row) => Date.now() - row.status.checkedAt < 15000);
  const running = current ? rows.filter((row) => row.status.state === "online").length : 0;
  const starting = current && rows.some((row) => row.status.state === "starting");

  const label = openFailed
    ? "Could not open dev servers. Retry"
    : current
      ? `Dev servers, ${running} running, ${rows.length} total`
      : "Dev servers, status unknown";

  return (
    <button
      type="button"
      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-10"
      aria-label={label}
      aria-haspopup="dialog"
      title={label}
      disabled={composer === undefined}
      onClick={() => {
        if (composer !== undefined)
          setOpenFailed(!composer.experimental_openPopup(devServersPopupId));
      }}
    >
      <Icon name="Server" className="size-4" aria-hidden="true" />
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${running > 0 && !openFailed ? "bg-success" : starting ? "bg-warning" : "bg-muted-foreground"}`}
      />
      <span aria-hidden="true">{openFailed ? "!" : current ? rows.length : "?"}</span>
    </button>
  );
}

export function HeaderDevServers({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  return isCompactViewport ? <ServerHeader key={threadId} threadId={threadId} /> : null;
}
