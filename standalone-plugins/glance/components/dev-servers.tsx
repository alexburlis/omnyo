import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_usePluginId,
  experimental_useThreadBootstrapData,
  UrlLink,
  useComposer,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type PluginThreadHeaderActionProps,
  type ExperimentalThreadCompanionProps,
} from "@omnyo/plugin-sdk/app";
import {
  rpcContract,
  serversRealtimeChannel,
  serversRealtimePayloadSchema,
  type DevServerRow,
  type DevServerShelf,
  type GlanceRpcContract,
} from "../contract";
import { Button } from "@omnyo/shared-ui/button";
import { DISCLOSURE_CHEVRON_TRANSITION } from "@omnyo/shared-ui/motion";
import { Popover, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-row";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { createRandomUuid } from "@omnyo/shared-ui/lib/random-uuid";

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
  stopped: "error",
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
  hostname: string;
  port: string;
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
    hostname: label.hostname,
    port: label.port,
    detail: fresh ? row.status.detail : null,
    guidance: serverGuidance(state, row.status.detail, fresh),
  };
}

const chipClass =
  "inline-flex h-7 min-w-0 max-w-60 items-center rounded-md bg-surface-recessed text-xs text-muted-foreground ring-1 ring-inset ring-border-hairline";

const controlClass =
  "inline-flex items-center justify-center rounded-md transition-colors hover:bg-state-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-state-active data-[state=open]:text-foreground disabled:opacity-50";

const chipActionClass = `${controlClass} h-7 w-6 shrink-0`;

const iconControlClass = `${controlClass} size-7 shrink-0 pointer-coarse:size-9`;

const listActionClass = `${controlClass} h-7 gap-1 px-2 font-medium text-foreground pointer-coarse:h-9`;

function canRestart(state: ServerState) {
  return state === "online" || state === "stopped" || state === "error";
}

const serverPopoverClass =
  "max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-2rem)] overflow-y-auto p-1.5";

const popoverActionRowClass =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50";

function ServerStatusText({ view }: { view: ServerView }) {
  return view.state === "error" ? (
    <span title={view.detail ?? undefined}>An error occurred</span>
  ) : (
    <span>{statusLabels[view.state]}</span>
  );
}

function ServerMetaRow({
  row,
  view,
  history,
}: {
  row: DevServerRow;
  view: ServerView;
  history: string | null;
}) {
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-1 text-caption text-muted-foreground wrap-anywhere">
      {view.state === "stopped" ? null : (
        <>
          <ServerStatusText view={view} />
          <span>·</span>
        </>
      )}
      <span>{row.preview.hostName}</span>
      {history === null ? null : (
        <>
          <span>·</span>
          <span>{history}</span>
        </>
      )}
    </div>
  );
}

function ServerChip({
  row,
  view,
  recent,
  serverError,
  onRestart,
  onRefresh,
}: {
  row: DevServerRow;
  view: ServerView;
  recent: boolean;
  serverError: string | null;
  onRestart: () => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { state, endpoint, hostname, port, guidance } = view;

  const restartable = canRestart(state) && serverError === null;

  const title =
    state === "stopped"
      ? `${endpoint} on ${row.preview.hostName}`
      : `${endpoint} · ${statusLabels[state]} on ${row.preview.hostName}`;

  const history = serverHistory(row, recent);
  const remoteHref = new URL(row.preview.remoteUrl, window.location.href).href;
  const note = guidance.error ?? guidance.hint;

  const trigger = (
    <button
      type="button"
      className={`${controlClass} h-full min-w-0 gap-1 pl-1.5 pr-1`}
      aria-busy={state === "starting" ? "true" : undefined}
      aria-label={`${endpoint}, ${statusLabels[state]}. Server details`}
      title={title}
    >
      {state === "starting" ? (
        <Icon
          name="Spinner"
          className="size-3.5 shrink-0 motion-safe:animate-spin"
          aria-hidden="true"
        />
      ) : (
        <StatusDot tone={statusTones[state]} />
      )}
      <span className="flex min-w-0 tabular-nums">
        <span className="truncate">{hostname}</span>
        {port ? <span className="shrink-0">:{port}</span> : null}
      </span>
      {state === "online" || state === "stopped" ? null : (
        <span className="shrink-0">{statusLabels[state]}</span>
      )}
    </button>
  );

  return (
    <div className={chipClass}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent
          align="end"
          side="top"
          sideOffset={FLOATING_PLACEMENT.gap.loose}
          mobileTitle={endpoint}
          aria-label={`Dev server ${endpoint}`}
          className={`w-60 ${serverPopoverClass}`}
        >
          <div className="px-2 py-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <StatusDot tone={statusTones[state]} />
              <span className="min-w-0 tabular-nums wrap-anywhere" title={row.preview.url}>
                {endpoint}
              </span>
            </div>
            <ServerMetaRow row={row} view={view} history={history} />
            {note !== null ? (
              <p
                className={`mt-1 text-[11px] ${
                  guidance.error !== null ? "text-destructive-text" : "text-muted-foreground"
                }`}
              >
                {note}
              </p>
            ) : null}
            {serverError !== null ? (
              <p className="mt-1 text-[11px] text-destructive-text" role="status">
                {serverError}
              </p>
            ) : null}
          </div>
          <div className="my-1 border-t border-border" />
          <div className="flex flex-col gap-0.5">
            {state === "online" ? (
              <UrlLink
                href={remoteHref}
                className={popoverActionRowClass}
                aria-label={`Open ${endpoint}`}
                onClick={() => setOpen(false)}
              >
                <Icon name="ArrowUpRight" className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Open</span>
              </UrlLink>
            ) : null}
            {restartable || state === "starting" ? (
              <button
                type="button"
                className={popoverActionRowClass}
                disabled={!restartable}
                aria-busy={state === "starting"}
                aria-label={`Restart ${endpoint}`}
                onClick={() => {
                  setOpen(false);
                  onRestart();
                }}
              >
                {state === "starting" ? (
                  <Icon
                    name="Spinner"
                    className="size-3.5 shrink-0 motion-safe:animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Icon name="RotateCcw" className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{state === "starting" ? "Starting…" : "Restart"}</span>
              </button>
            ) : null}
            {state === "unknown" || serverError !== null ? (
              <button
                type="button"
                className={popoverActionRowClass}
                onClick={() => {
                  onRefresh();
                  setOpen(false);
                }}
              >
                <Icon name="RotateCcw" className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{serverError !== null ? "Retry" : "Refresh"}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={popoverActionRowClass}
              onClick={() => {
                void experimental_copyToClipboard({ text: row.preview.url });
                setOpen(false);
              }}
            >
              <Icon name="Copy" className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Copy URL</span>
            </button>
          </div>
        </PopoverContent>
      </Popover>
      {restartable ? (
        <span aria-hidden="true" className="h-3.5 border-l border-border-hairline" />
      ) : null}
      {state === "online" ? (
        <UrlLink
          href={remoteHref}
          className={chipActionClass}
          aria-label={`Open ${endpoint}`}
          title={`Open ${endpoint}`}
        >
          <Icon name="ArrowUpRight" className="size-3.5 shrink-0" aria-hidden="true" />
        </UrlLink>
      ) : null}
      {restartable ? (
        <button
          type="button"
          className={chipActionClass}
          aria-label={`Restart ${endpoint}`}
          title={`Restart ${endpoint}`}
          onClick={onRestart}
        >
          <Icon name="RotateCcw" className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function ServerListRow({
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
  const { state, endpoint, guidance } = view;
  const restartable = canRestart(state);
  const history = serverHistory(row, recent);
  const remoteHref = new URL(row.preview.remoteUrl, window.location.href).href;
  const note = guidance.error ?? guidance.hint;

  return (
    <li className="rounded-lg bg-surface-recessed px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-[1_1_8rem] items-start gap-1.5">
          <StatusDot tone={statusTones[state]} className="mt-0.5" label={statusLabels[state]} />
          <div className="min-w-0">
            <div
              className="font-medium tabular-nums text-foreground wrap-anywhere"
              title={row.preview.url}
            >
              {endpoint}
            </div>
            <ServerMetaRow row={row} view={view} history={null} />
          </div>
        </div>
        <div
          role="group"
          aria-label={`Actions for ${endpoint}`}
          className="ml-auto flex shrink-0 items-center rounded-md bg-surface-raised text-muted-foreground ring-1 ring-inset ring-border-hairline"
        >
          {state === "online" ? (
            <UrlLink href={remoteHref} className={listActionClass} aria-label={`Open ${endpoint}`}>
              Open
              <Icon name="ArrowUpRight" className="size-3.5" aria-hidden="true" />
            </UrlLink>
          ) : null}
          {restartable || state === "starting" ? (
            <button
              type="button"
              className={state === "online" ? iconControlClass : listActionClass}
              disabled={!restartable}
              aria-busy={state === "starting"}
              aria-label={`Restart ${endpoint}`}
              title={`Restart ${endpoint}`}
              onClick={restart}
            >
              {state === "starting" ? (
                <Icon
                  name="Spinner"
                  className="size-3.5 motion-safe:animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Icon name="RotateCcw" className="size-3.5" aria-hidden="true" />
              )}
              {state === "stopped" || state === "error" ? "Restart" : null}
            </button>
          ) : null}
          <button
            type="button"
            className={iconControlClass}
            aria-label={`Copy URL for ${endpoint}`}
            title="Copy URL"
            onClick={() => void experimental_copyToClipboard({ text: row.preview.url })}
          >
            <Icon name="Copy" className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      {history === null ? null : (
        <p className="mt-1 pl-4.5 text-caption text-muted-foreground">{history}</p>
      )}
      {note !== null ? (
        <p
          className={`mt-1 pl-4.5 text-caption wrap-anywhere ${
            guidance.error !== null ? "text-destructive-text" : "text-muted-foreground"
          }`}
        >
          {note}
        </p>
      ) : null}
    </li>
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
  const bootstrapResult = bootstrap.status === "ready" ? bootstrap.result : undefined;

  const bootstrapShelf = useMemo(() => {
    if (bootstrapResult === undefined) return null;

    const parsed = rpcContract["servers.read"].output.safeParse(bootstrapResult);

    return parsed.success ? parsed.data : null;
  }, [bootstrapResult]);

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
    const requestId = createRandomUuid();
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

function DevServersList({
  shelf,
  views,
  error,
  restart,
  refresh,
}: {
  shelf: DevServerShelf | null;
  views: Array<{ row: DevServerRow; view: ServerView }>;
  error: string | null;
  restart: (previewId: string, force?: boolean) => Promise<void>;
  refresh: () => Promise<void>;
}) {
  return (
    <div className="w-full min-w-0">
      {views.length === 0 && error === null ? (
        <p className="rounded-md border border-dashed border-border px-2.5 py-3 text-center text-xs text-muted-foreground">
          This chat hasn't started a dev server yet.
        </p>
      ) : null}
      {views.length === 0 ? null : (
        <ul aria-label="Dev servers" className="flex flex-col gap-1.5">
          {views.map(({ row, view }) => (
            <ServerListRow
              key={row.preview.id}
              row={row}
              view={view}
              recent={row.preview.id === shelf?.recent?.preview.id}
              restart={() => void restart(row.preview.id, view.state === "online")}
            />
          ))}
        </ul>
      )}
      {error !== null ? (
        <div
          className="mt-1 flex min-h-8 items-center gap-2 rounded-md bg-surface-recessed py-1 pr-1 pl-2 text-xs text-muted-foreground"
          role="status"
        >
          <Icon name="AlertCircle" className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{error}</span>
          <Button variant="soft" size="xs" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function DevServers({ threadId }: { threadId: string }) {
  const { shelf, views, error, restart, refresh } = useServerViews(threadId);

  return (
    <DevServersList shelf={shelf} views={views} error={error} restart={restart} refresh={refresh} />
  );
}

type PanelProps = Pick<ExperimentalThreadCompanionProps, "experimental_panel">;

function DevServerChips({
  threadId,
  experimental_panel: Panel,
}: { threadId: string } & PanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const { shelf, views, error, restart, refresh } = useServerViews(threadId);

  if (views.length === 0 && error === null) return null;

  const single = views.length === 1 ? views[0] : null;
  const running = views.filter(({ view }) => view.state === "online").length;
  const summary = `${running} of ${views.length}`;
  const unavailable = views.some(({ view }) => view.state === "unknown");

  const label =
    error ?? (unavailable ? "Server status unknown." : `${summary} dev servers running.`);

  if (Panel)
    return (
      <Panel
        title="Dev servers"
        icon={<Icon name="Server" className="size-4" aria-hidden="true" />}
        triggerLabel={label + " Show dev servers"}
        trigger={
          <span title={label} className="inline-flex items-center gap-1">
            <Icon name="Server" className="size-4" aria-hidden="true" />
            <StatusDot
              tone={
                error
                  ? "warning"
                  : views.some(({ view }) => statusTones[view.state] === "error")
                    ? "error"
                    : unavailable
                      ? "neutral"
                      : single
                        ? statusTones[single.view.state]
                        : running === views.length
                          ? "active"
                          : "warning"
              }
              className="size-2"
            />
            {views.length > 1 && <span className="tabular-nums">{views.length}</span>}
          </span>
        }
      >
        <div className="p-2">
          <DevServersList
            shelf={shelf}
            views={views}
            error={error}
            restart={restart}
            refresh={refresh}
          />
        </div>
      </Panel>
    );

  return (
    <section aria-label="Dev servers" className="flex min-w-0 items-center">
      {single ? (
        <ServerChip
          key={single.row.preview.id}
          row={single.row}
          view={single.view}
          recent={single.row.preview.id === shelf?.recent?.preview.id}
          serverError={error}
          onRestart={() => void restart(single.row.preview.id, single.view.state === "online")}
          onRefresh={() => void refresh()}
        />
      ) : (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`group/servers ${chipClass} ${controlClass} gap-1.5 px-2`}
              aria-label={`${label} Show dev servers`}
              title={label}
            >
              {error !== null ? (
                <StatusDot tone="warning" />
              ) : views.length > 3 ? (
                <Icon name="Terminal" className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <span aria-hidden="true" className="flex items-center gap-1">
                  {views.map(({ row, view }) => (
                    <StatusDot
                      key={row.preview.id}
                      tone={statusTones[view.state]}
                      className="size-2.5"
                    />
                  ))}
                </span>
              )}
              <span className="min-w-0 truncate font-medium tabular-nums">
                {views.length ? `${views.length} servers` : "Dev servers"}
              </span>
              <Icon
                name="ChevronUp"
                className={`size-3.5 shrink-0 group-data-[state=open]/servers:rotate-180 ${DISCLOSURE_CHEVRON_TRANSITION}`}
                aria-hidden="true"
              />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            side="top"
            sideOffset={FLOATING_PLACEMENT.gap.loose}
            ref={panel}
            autoFocusRef={panel}
            mobileTitle="Dev servers"
            aria-label="Dev servers"
            className={`w-80 ${serverPopoverClass}`}
          >
            <div className="flex items-center justify-between gap-2 px-2 pt-1 pb-2 text-xs">
              <span className="flex items-center gap-1.5 font-medium text-foreground">
                <Icon
                  name="Terminal"
                  className="size-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
                Dev servers
              </span>
              {error !== null ? null : (
                <span className="text-caption tabular-nums text-muted-foreground">
                  {unavailable ? "Status unknown" : `${summary} running`}
                </span>
              )}
            </div>
            <DevServersList
              shelf={shelf}
              views={views}
              error={error}
              restart={restart}
              refresh={refresh}
            />
          </PopoverContent>
        </Popover>
      )}
    </section>
  );
}

export function ComposerDevServers({ experimental_panel }: PanelProps) {
  const composer = useComposer();
  const compact = useIsCompactViewport();

  return (!compact || experimental_panel) && composer.scope.kind === "thread" ? (
    <DevServerChips
      experimental_panel={experimental_panel}
      key={composer.scope.threadId}
      threadId={composer.scope.threadId}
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

function ServerHeader({ threadId }: { threadId: string }) {
  const { shelf, views, rows, fresh, error, restart, refresh } = useServerViews(threadId);

  if (rows.length === 0 && error === null) return null;
  const current = fresh && rows.every((row) => Date.now() - row.status.checkedAt < 15000);
  const running = current ? rows.filter((row) => row.status.state === "online").length : 0;
  const starting = current && rows.some((row) => row.status.state === "starting");

  const hasRed =
    current && rows.some((row) => row.status.state === "stopped" || row.status.state === "error");

  const label = current
    ? `Dev servers, ${running} running, ${rows.length} total`
    : "Dev servers, status unknown";

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-10"
          aria-label={label}
          title={label}
        >
          <Icon name="Terminal" className="size-4" aria-hidden="true" />
          <StatusDot
            tone={running > 0 ? "active" : starting ? "pending" : hasRed ? "error" : "neutral"}
          />
          <span aria-hidden="true">{current ? rows.length : "?"}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={FLOATING_PLACEMENT.gap.loose}
        mobileTitle="Dev servers"
        aria-label="Dev servers"
        className={`w-80 ${serverPopoverClass}`}
      >
        <DevServersList
          shelf={shelf}
          views={views}
          error={error}
          restart={restart}
          refresh={refresh}
        />
      </PopoverContent>
    </Popover>
  );
}

export function HeaderDevServers({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  return isCompactViewport ? <ServerHeader key={threadId} threadId={threadId} /> : null;
}
