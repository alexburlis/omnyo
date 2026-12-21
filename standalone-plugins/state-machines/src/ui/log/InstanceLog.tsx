import { experimental_Icon as Icon, experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { errorFromCatch, type SmError, useSmClient } from "../data/client.js";
import type { HistoryEntry, HistoryKind, LogPage } from "../data/contract.js";
import { useInstance } from "../data/hooks.js";
import {
  Button,
  Dialog,
  ErrorAlert,
  formatAbsolute,
  formatClock,
  Skeleton,
} from "../primitives.js";

const FILTERS: { id: string; label: string; kinds: HistoryKind[] }[] = [
  { id: "transitions", label: "Transitions", kinds: ["transition", "event"] },
  { id: "steps", label: "Steps", kinds: ["step"] },
  { id: "people", label: "Decisions and controls", kinds: ["decision", "control"] },
  { id: "problems", label: "Problems", kinds: ["problem"] },
];

const ALL_KINDS: HistoryKind[] = ["transition", "event", "step", "control", "decision", "problem"];

/** What a run did, without the raw events that only drove its transitions. */
const SUMMARY_KINDS: HistoryKind[] = ["transition", "step", "control", "decision", "problem"];

const KIND_GLYPH: Record<HistoryKind, string> = {
  transition: "ArrowRight",
  event: "Zap",
  step: "Play",
  control: "SlidersHorizontal",
  decision: "UserRound",
  problem: "AlertTriangle",
};

type OlderPageState = { kind: "idle" } | { kind: "loading" } | { kind: "error"; error: SmError };

type LogState =
  | { kind: "loading-initial"; generation: number }
  | { kind: "error-initial"; generation: number; error: SmError }
  | {
      kind: "ready";
      generation: number;
      entries: HistoryEntry[];
      nextCursor: number | null;
      newCount: number;
      older: OlderPageState;
    };

type OutputState =
  | { kind: "loading"; invocationId: string; generation: number; pages: LogPage[] }
  | { kind: "ready"; invocationId: string; generation: number; pages: LogPage[] }
  | { kind: "error"; invocationId: string; generation: number; pages: LogPage[]; error: SmError };

function dayLabel(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);

  if (date.toDateString() === today.toDateString()) return "Today";

  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";

  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function InstanceLog({
  instanceId,
  limit = 50,
  compact = false,
  summary = false,
}: {
  instanceId: string;
  limit?: number;
  compact?: boolean;
  /** A short digest for a run card: dated, without raw events, details closed. */
  summary?: boolean;
}) {
  const client = useSmClient();
  const [filters, setFilters] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [logState, setLogState] = useState<LogState>({ kind: "loading-initial", generation: 0 });
  const [outputFor, setOutputFor] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const searchId = useId();
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const logStateRef = useRef(logState);
  logStateRef.current = logState;

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const kinds = useMemo(() => {
    const selected = FILTERS.filter((filter) => filters.includes(filter.id)).flatMap(
      (filter) => filter.kinds,
    );

    if (selected.length > 0) return selected;

    return summary ? SUMMARY_KINDS : ALL_KINDS;
  }, [filters, summary]);

  const instanceQuery = useInstance(instanceId);
  const instanceUpdatedAt = instanceQuery.updatedAt;

  const stateTitles = useMemo(
    () =>
      new Map(
        (instanceQuery.data?.definition.states ?? []).map((state) => [state.id, state.title]),
      ),
    [instanceQuery.data?.definition.states],
  );

  const latestUpdatedAtRef = useRef(instanceUpdatedAt);
  latestUpdatedAtRef.current = instanceUpdatedAt;
  const syncedUpdatedAtRef = useRef<number | null>(null);

  const loadFirst = useCallback(
    async (generation: number) => {
      try {
        const page = await client.call("sm_history_list", {
          instanceId,
          before: null,
          limit,
          kinds,
        });

        if (!mountedRef.current || generationRef.current !== generation) return;

        setLogState((previous) => {
          let newCount = 0;

          if (
            previous.kind === "ready" &&
            previous.generation === generation &&
            previous.entries.length > 0
          ) {
            const newest = previous.entries[0]?.seq ?? 0;
            const fresh = page.entries.filter((entry) => entry.seq > newest).length;

            const scrolled =
              (listRef.current?.closest(".stm-scroll-host, .stm-page-body")?.scrollTop ?? 0) > 80;

            newCount = scrolled && fresh > 0 ? previous.newCount + fresh : previous.newCount;
          }

          return {
            kind: "ready",
            generation,
            entries: page.entries,
            nextCursor: page.nextCursor,
            newCount,
            older: { kind: "idle" },
          };
        });
      } catch (caught) {
        if (!mountedRef.current || generationRef.current !== generation) return;

        setLogState({
          kind: "error-initial",
          generation,
          error: errorFromCatch(caught instanceof Error ? caught : null),
        });
      }
    },
    [client, instanceId, kinds, limit],
  );

  const loadFirstRef = useRef(loadFirst);
  loadFirstRef.current = loadFirst;

  useEffect(() => {
    const generation = ++generationRef.current;
    syncedUpdatedAtRef.current = latestUpdatedAtRef.current;
    setLogState({ kind: "loading-initial", generation });
    void loadFirst(generation);
  }, [loadFirst]);

  useEffect(() => {
    if (instanceUpdatedAt === null || instanceUpdatedAt === syncedUpdatedAtRef.current) return;

    syncedUpdatedAtRef.current = instanceUpdatedAt;
    void loadFirstRef.current(generationRef.current);
  }, [instanceUpdatedAt]);

  const loadOlder = async () => {
    const current = logStateRef.current;

    if (current.kind !== "ready" || current.nextCursor === null || current.older.kind === "loading")
      return;

    const { generation, nextCursor } = current;

    setLogState((previous) =>
      previous.kind === "ready" && previous.generation === generation
        ? { ...previous, older: { kind: "loading" } }
        : previous,
    );

    try {
      const page = await client.call("sm_history_list", {
        instanceId,
        before: nextCursor,
        limit,
        kinds,
      });

      if (!mountedRef.current || generationRef.current !== generation) return;

      setLogState((previous) =>
        previous.kind === "ready" && previous.generation === generation
          ? {
              ...previous,
              entries: [...previous.entries, ...page.entries],
              nextCursor: page.nextCursor,
              older: { kind: "idle" },
            }
          : previous,
      );
    } catch (caught) {
      if (!mountedRef.current || generationRef.current !== generation) return;

      const olderError = errorFromCatch(caught instanceof Error ? caught : null);

      setLogState((previous) =>
        previous.kind === "ready" && previous.generation === generation
          ? { ...previous, older: { kind: "error", error: olderError } }
          : previous,
      );
    }
  };

  const entries = logState.kind === "ready" ? logState.entries : null;
  const newCount = logState.kind === "ready" ? logState.newCount : 0;
  const nextCursor = logState.kind === "ready" ? logState.nextCursor : null;

  const olderError =
    logState.kind === "ready" && logState.older.kind === "error" ? logState.older.error : null;

  const loadingOlder = logState.kind === "ready" && logState.older.kind === "loading";

  const visible = (entries ?? []).filter(
    (entry) =>
      search.trim().length === 0 ||
      `${entry.text} ${entry.detail.map((item) => item.value).join(" ")}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );

  const now = Date.now();
  let lastDay = "";

  return (
    <div className="stm-log">
      {compact ? null : (
        <div className="stm-log-toolbar">
          <div className="stm-filter-group" role="group" aria-label="Filter events">
            {FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                className="stm-filter-chip"
                aria-pressed={filters.includes(filter.id)}
                onClick={() =>
                  setFilters((current) =>
                    current.includes(filter.id)
                      ? current.filter((id) => id !== filter.id)
                      : [...current, filter.id],
                  )
                }
              >
                {filter.label}
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor={searchId}>
            Search loaded events
          </label>
          <input
            id={searchId}
            className="stm-input stm-log-search"
            placeholder="Search loaded events"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button
            icon="ArrowReloadHorizontal"
            ariaLabel="Refresh log"
            onClick={() => void loadFirst(generationRef.current)}
          />
        </div>
      )}
      {newCount > 0 ? (
        <button
          type="button"
          className="stm-log-new"
          onClick={() => {
            setLogState((previous) =>
              previous.kind === "ready" ? { ...previous, newCount: 0 } : previous,
            );
            listRef.current?.closest(".stm-scroll-host, .stm-page-body")?.scrollTo({ top: 0 });
          }}
        >
          {newCount} new event{newCount === 1 ? "" : "s"}
        </button>
      ) : null}
      {logState.kind === "error-initial" ? (
        <ErrorAlert error={logState.error} onRetry={() => void loadFirst(generationRef.current)} />
      ) : null}
      {logState.kind === "loading-initial" ? <Skeleton rows={compact ? 3 : 8} height={22} /> : null}
      {entries !== null && visible.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">No events yet.</p>
      ) : null}
      <ol ref={listRef} className="stm-log-list">
        {visible.map((entry) => {
          const day = dayLabel(entry.at, now);
          const header = day !== lastDay && (!compact || summary) ? day : null;

          lastDay = day;

          return (
            <LogRow
              key={entry.seq}
              entry={entry}
              header={header}
              summary={summary}
              stateTitles={stateTitles}
              onOutput={setOutputFor}
            />
          );
        })}
      </ol>
      {olderError !== null ? (
        <p className="m-0 text-sm">
          Couldn't load older events.{" "}
          <button type="button" className="stm-link" onClick={() => void loadOlder()}>
            Try again
          </button>
        </p>
      ) : null}
      {!compact && nextCursor !== null && olderError === null ? (
        <Button pending={loadingOlder} onClick={() => void loadOlder()}>
          Load older
        </Button>
      ) : null}
      {outputFor === null ? null : (
        <OutputDialog invocationId={outputFor} onClose={() => setOutputFor(null)} />
      )}
    </div>
  );
}

function formatLogText(entry: HistoryEntry, stateTitles: ReadonlyMap<string, string>): string {
  if (entry.kind !== "transition" || stateTitles.size === 0) return entry.text;

  const parts = entry.text.split(" → ");

  if (parts.length !== 2) return entry.text;

  const fromId = parts[0] ?? "";
  const toId = parts[1] ?? "";

  return `${stateTitles.get(fromId) ?? fromId} → ${stateTitles.get(toId) ?? toId}`;
}

function LogRow({
  entry,
  header,
  summary,
  stateTitles,
  onOutput,
}: {
  entry: HistoryEntry;
  header: string | null;
  summary: boolean;
  stateTitles: ReadonlyMap<string, string>;
  onOutput(invocationId: string): void;
}) {
  const navigate = experimental_useAppNavigate();
  const [open, setOpen] = useState(entry.problem && !summary);
  const detailId = useId();
  const hasDetail = entry.detail.length > 0 || entry.invocationId !== null;
  const labelText = formatLogText(entry, stateTitles);

  return (
    <li className={`stm-log-row${entry.problem ? " stm-log-row--problem" : ""}`}>
      {header === null ? null : <div className="stm-log-day">{header}</div>}
      <div className="stm-log-line">
        <time
          className="stm-log-time"
          dateTime={formatAbsolute(entry.at)}
          title={formatAbsolute(entry.at)}
        >
          {formatClock(entry.at)}
        </time>
        <Icon
          name={KIND_GLYPH[entry.kind]}
          fallback="Circle"
          aria-hidden
          className="stm-log-glyph"
        />
        <span className="stm-log-text">
          {labelText}
          {entry.coalescedCount > 1 ? (
            <span className="text-muted-foreground">
              {" "}
              · {entry.coalescedCount} checks coalesced
            </span>
          ) : null}
          {entry.disposition === null ? null : (
            <span className="text-muted-foreground"> · {entry.disposition}</span>
          )}
        </span>
        <span className="stm-log-actor text-muted-foreground">
          {entry.actor.kind === "system"
            ? summary
              ? null
              : "system"
            : entry.actor.kind === "client"
              ? "Omnyo client"
              : null}
          {entry.actor.kind === "agent" ? (
            <button
              type="button"
              className="stm-link"
              onClick={() =>
                entry.actor.kind === "agent" &&
                navigate.toThread(entry.actor.threadId, { split: true })
              }
            >
              {entry.actor.title}
            </button>
          ) : null}
        </span>
        {hasDetail ? (
          <button
            type="button"
            className="stm-tool"
            aria-expanded={open}
            aria-controls={detailId}
            aria-label={open ? "Hide details" : "Show details"}
            onClick={() => setOpen((value) => !value)}
          >
            <Icon name={open ? "ChevronUp" : "ChevronDown"} aria-hidden />
          </button>
        ) : null}
      </div>
      {open && hasDetail ? (
        <div id={detailId} className="stm-log-detail">
          <dl className="flex flex-col gap-1 m-0">
            {entry.detail.map((item) => (
              <div key={item.label} className="stm-kv-row">
                <dt className="text-muted-foreground">{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
          {entry.invocationId !== null && entry.kind === "step" ? (
            <Button
              icon="FileText"
              onClick={() => entry.invocationId !== null && onOutput(entry.invocationId)}
            >
              Output
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function OutputDialog({ invocationId, onClose }: { invocationId: string; onClose(): void }) {
  const client = useSmClient();
  const generationRef = useRef(0);
  const mountedRef = useRef(true);

  const [state, setState] = useState<OutputState>({
    kind: "loading",
    invocationId,
    generation: 0,
    pages: [],
  });

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadPage = useCallback(
    async (targetId: string, generation: number, cursor: number) => {
      setState((previous) =>
        previous.invocationId === targetId && previous.generation === generation
          ? { kind: "loading", invocationId: targetId, generation, pages: previous.pages }
          : previous,
      );

      try {
        const page = await client.call("sm_log_read", {
          invocationId: targetId,
          cursor,
          limit: 32768,
        });

        if (!mountedRef.current || generationRef.current !== generation) return;

        setState((previous) => {
          if (previous.invocationId !== targetId || previous.generation !== generation)
            return previous;

          return {
            kind: "ready",
            invocationId: targetId,
            generation,
            pages: [...previous.pages, page],
          };
        });
      } catch (caught) {
        if (!mountedRef.current || generationRef.current !== generation) return;

        const error = errorFromCatch(caught instanceof Error ? caught : null);

        setState((previous) =>
          previous.invocationId === targetId && previous.generation === generation
            ? { kind: "error", invocationId: targetId, generation, pages: previous.pages, error }
            : previous,
        );
      }
    },
    [client],
  );

  useEffect(() => {
    const generation = ++generationRef.current;
    setState({ kind: "loading", invocationId, generation, pages: [] });
    void loadPage(invocationId, generation, 0);
  }, [invocationId, loadPage]);

  const pages = state.pages;
  const last = pages.at(-1);
  const text = pages.map((page) => page.text).join("");
  const loading = state.kind === "loading";

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Step output"
      wide
      footer={<Button onClick={onClose}>Close</Button>}
    >
      {state.kind === "error" ? (
        <ErrorAlert
          error={state.error}
          onRetry={() => void loadPage(state.invocationId, state.generation, last?.nextCursor ?? 0)}
        />
      ) : null}
      {pages.length === 0 && loading ? <Skeleton rows={6} height={14} /> : null}
      {pages.length > 0 ? (
        <pre className="max-h-[50vh] overflow-auto m-0 p-2.5 rounded-lg bg-surface-recessed text-xs whitespace-pre-wrap [overflow-wrap:anywhere] font-mono">
          {text.length > 0 ? text : "No output."}
        </pre>
      ) : null}
      {pages.some((page) => page.truncated) ? (
        <p className="m-0 text-sm text-muted-foreground">
          Output reached the 1 MiB cap and was truncated.
        </p>
      ) : null}
      {last?.nextCursor != null ? (
        <Button
          pending={loading}
          onClick={() => void loadPage(state.invocationId, state.generation, last.nextCursor ?? 0)}
        >
          Load more
        </Button>
      ) : null}
    </Dialog>
  );
}
