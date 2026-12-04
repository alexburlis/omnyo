import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { z } from "zod";
import {
  definePluginApp,
  experimental_usePluginId,
  experimental_useAppNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import {
  CHANGED,
  assertNever,
  dimensionSchema,
  dimensions,
  type Dimension,
  type Group,
  type ReportInput,
  type SpeedGroup,
  type rpcContract,
} from "./contract";
import {
  deferHiddenCoalescer,
  initialStatsPanelState,
  isReportLoading,
  queryInput,
  reportError,
  reportSnapshot,
  resolveStyleLoadState,
  scheduleVisibleCoalescer,
  statsPanelReducer,
  type CoalesceMode,
  type CoalescerState,
  type StyleLoadState,
} from "./lib/panel-state";
import { Button } from "@omnyo/shared-ui/button";
import { StatsSummary } from "./components/stats-summary";
import { StatsOverview } from "./components/stats-overview";
import { StatsSpeed } from "./components/stats-speed";
import { StatsHealth } from "./components/stats-health";
import { StatsSkeleton } from "./components/stats-skeleton";
import { waitForStatsStyles } from "./components/stats-styles";
import { dimensionLabels, downloadReport, groupLabel, timestamp } from "./components/stats-format";
import "./app.css";

interface StatsPanelProps {
  subPath: string;
}

interface RangeOption {
  key: ReportInput["range"];
  label: string;
}

const ranges: RangeOption[] = [
  { key: "hour", label: "Last hour" },
  { key: "day", label: "24 hours" },
  { key: "week", label: "7 days" },
  { key: "month", label: "30 days" },
  { key: "year", label: "1 year" },
  { key: "all", label: "All time" },
];

const signalSchema = z.object({ live: z.boolean(), data: z.boolean() });

const shortcuts: Dimension[] = ["model", "chatRole", "agentRole", "effort", "provider", "machine"];

function StatsStyledPanel(props: StatsPanelProps) {
  const pluginId = experimental_usePluginId();

  const [styleState, setStyleState] = useState<StyleLoadState>(() => ({
    kind: "loading",
    pluginId,
  }));

  useEffect(() => {
    const controller = new AbortController();

    async function loadStyles() {
      try {
        await waitForStatsStyles(pluginId, controller.signal);

        if (!controller.signal.aborted) setStyleState({ kind: "ready", pluginId });
      } catch (error) {
        if (!controller.signal.aborted)
          setStyleState({
            kind: "failed",
            pluginId,
            error: error instanceof Error ? error : new Error("Stats stylesheet could not load."),
          });
      }
    }

    void loadStyles();

    return () => controller.abort();
  }, [pluginId]);

  const activeState = resolveStyleLoadState(styleState, pluginId);

  switch (activeState.kind) {
    case "failed":
      throw activeState.error;

    case "loading":
      return (
        <div
          data-testid="stats-style-pending"
          aria-label="Stats"
          aria-busy="true"
          style={{
            width: "100%",
            height: "100%",
            minHeight: 0,
            overflowY: "auto",
            scrollbarGutter: "stable",
          }}
        />
      );

    case "ready":
      return <StatsPanel {...props} />;

    default:
      return assertNever(activeState);
  }
}

function StatsPanel({ subPath }: StatsPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();
  const connection = useRealtimeConnectionState();
  const [panel, dispatch] = useReducer(statsPanelReducer, initialStatsPanelState);
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);
  const liveSequence = useRef(0);
  const coalescerRef = useRef<CoalescerState>({ kind: "idle" });
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const refreshingRef = useRef(false);
  const previousConnection = useRef(connection);
  const { query, load: loadState, summary, liveError } = panel;
  const { range, groupBy, activeFilters, offset, searchDraft, search } = query;

  const input = useMemo<ReportInput>(
    () => queryInput({ range, groupBy, activeFilters, offset, searchDraft: "", search }),
    [range, groupBy, activeFilters, offset, search],
  );

  const key = JSON.stringify(input);
  const snapshot = reportSnapshot(loadState);
  const report = snapshot?.report ?? null;
  const current = snapshot?.key === key;
  const loading = isReportLoading(loadState);
  const error = reportError(loadState);
  const view = subPath === "speed" ? "speed" : subPath === "coverage" ? "coverage" : "overview";

  const cancelSearchDebounce = useCallback(() => {
    if (searchTimerRef.current !== null) {
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
  }, []);

  const load = useCallback(async () => {
    const request = ++sequence.current;
    dispatch({ type: "REPORT_LOAD_STARTED" });

    try {
      const result = await rpc.call("report", input);

      if (request !== sequence.current || !mountedRef.current) return;
      dispatch({
        type: "REPORT_LOADED",
        snapshot: {
          key: JSON.stringify(input),
          report: result,
          groupBy: input.groupBy,
          offset: input.offset,
        },
      });
    } catch {
      if (request === sequence.current && mountedRef.current)
        dispatch({ type: "REPORT_LOAD_FAILED", error: "Could not load Stats. Refresh to retry." });
    }
  }, [rpc, input]);

  const loadSummary = useCallback(async () => {
    const request = ++liveSequence.current;

    try {
      const result = await rpc.call("summary", null);

      if (request === liveSequence.current && mountedRef.current)
        dispatch({ type: "SUMMARY_LOADED", summary: result });
    } catch {
      if (request === liveSequence.current && mountedRef.current)
        dispatch({
          type: "SUMMARY_FAILED",
          error: "Could not update live Stats. Refresh to retry.",
        });
    }
  }, [rpc]);

  const clearCoalescer = useCallback(() => {
    if (coalescerRef.current.kind === "scheduled") clearTimeout(coalescerRef.current.timer);
    coalescerRef.current = { kind: "idle" };
  }, []);

  const schedule = useCallback(
    (requestedMode: CoalesceMode) => {
      if (document.hidden) {
        coalescerRef.current = deferHiddenCoalescer(
          coalescerRef.current,
          requestedMode,
          clearTimeout,
        );

        return;
      }

      coalescerRef.current = scheduleVisibleCoalescer(coalescerRef.current, requestedMode, () =>
        setTimeout(() => {
          const currentCoalescer = coalescerRef.current;
          coalescerRef.current = { kind: "idle" };

          if (currentCoalescer.kind === "scheduled")
            void (currentCoalescer.mode === "report" ? load() : loadSummary());
        }, 750),
      );
    },
    [load, loadSummary],
  );

  const scheduleLoad = useCallback(() => schedule("report"), [schedule]);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      cancelSearchDebounce();
      clearCoalescer();
      liveSequence.current += 1;
    };
  }, [cancelSearchDebounce, clearCoalescer]);

  useEffect(() => {
    void load();

    return () => {
      sequence.current += 1;
      clearCoalescer();
    };
  }, [load, clearCoalescer]);

  useEffect(() => {
    if (connection === "connected" && previousConnection.current === "reconnecting") scheduleLoad();
    previousConnection.current = connection;
  }, [connection, scheduleLoad]);

  useEffect(() => {
    const visibilityChanged = () => {
      if (!document.hidden && coalescerRef.current.kind === "deferred_hidden")
        schedule(coalescerRef.current.mode);
    };

    document.addEventListener("visibilitychange", visibilityChanged);

    return () => document.removeEventListener("visibilitychange", visibilityChanged);
  }, [schedule]);

  useRealtime(CHANGED, (payload) => {
    const signal = signalSchema.safeParse(payload);
    schedule(!signal.success || signal.data.data || !signal.data.live ? "report" : "summary");
  });

  const refresh = async () => {
    if (refreshingRef.current || !mountedRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);

    try {
      await rpc.call("refresh", null);

      if (!mountedRef.current) return;
      await load();

      if (!mountedRef.current) return;
      await loadSummary();
    } catch {
      if (mountedRef.current)
        dispatch({ type: "REFRESH_FAILED", error: "Could not reconcile Stats. Refresh to retry." });
    } finally {
      refreshingRef.current = false;

      if (mountedRef.current) setRefreshing(false);
    }
  };

  const onSearchChange = (value: string) => {
    dispatch({ type: "SET_SEARCH_DRAFT", searchDraft: value });
    cancelSearchDebounce();
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      dispatch({ type: "COMMIT_SEARCH" });
    }, 250);
  };

  const addFilter = (group: Group) => {
    cancelSearchDebounce();
    dispatch({
      type: "ADD_FILTER",
      dimension: groupBy,
      key: group.key,
      label: report ? groupLabel(group, groupBy, report.health) : group.label,
    });
  };

  const removeFilter = (dimension: Dimension) => {
    dispatch({ type: "REMOVE_FILTER", dimension });
  };

  const inspectSpeed = (group: SpeedGroup) => {
    cancelSearchDebounce();
    dispatch({ type: "INSPECT_SPEED", group });
    navigate.toPluginPanel("stats");
  };

  const inspectFacet = (dimension: Dimension, facetKey: string, label: string) => {
    cancelSearchDebounce();
    dispatch({ type: "INSPECT_FACET", dimension, key: facetKey, label });
  };

  const setGroupByAtomic = (nextGroupBy: Dimension) => {
    cancelSearchDebounce();
    dispatch({ type: "SET_GROUP_BY", groupBy: nextGroupBy });
  };

  const filtered = dimensions.some((dimension) => activeFilters[dimension] !== undefined);

  return (
    <div
      data-testid="stats-panel"
      aria-busy={loading}
      className="stats-page h-full min-h-0 overflow-y-auto"
      style={{ scrollbarGutter: "stable" }}
    >
      <main className="stats-container">
        <header className="stats-masthead">
          <div className="stats-brand">
            <svg className="stats-brand-mark" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M4 17V7h6l4 10h6V7M4 12h16"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="4" cy="7" r="2" fill="currentColor" />
              <circle cx="20" cy="17" r="2" fill="currentColor" />
              <circle cx="12" cy="12" r="2" fill="currentColor" />
            </svg>
            <div>
              <p className="stats-eyebrow">Agent observatory</p>
              <h1>Stats</h1>
            </div>
          </div>
          <div className="stats-masthead-actions">
            <span
              className="stats-status"
              data-ready={connection === "connected" && summary?.liveReady === true}
            >
              <span className="stats-status-dot" aria-hidden="true" />
              {connection !== "connected"
                ? "Connecting"
                : summary?.liveReady
                  ? "Live telemetry"
                  : "Reconciling"}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              className="stats-refresh"
              onClick={() => {
                void refresh();
              }}
            >
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M13 6a5 5 0 1 0 .3 3M13 2v4H9"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Refresh
            </Button>
          </div>
        </header>
        <StatsSummary summary={summary} />
        <nav aria-label="Stats views" className="stats-nav">
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={view === "overview"}
            onClick={() => navigate.toPluginPanel("stats")}
          >
            Overview
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={view === "speed"}
            onClick={() => navigate.toPluginPanel("stats", { subPath: "speed" })}
          >
            Model speed
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={view === "coverage"}
            onClick={() => navigate.toPluginPanel("stats", { subPath: "coverage" })}
          >
            Coverage & storage
          </Button>
        </nav>
        <div className="h-6 overflow-hidden -my-2 text-xs" aria-live="polite">
          {(error || liveError || report?.health.error) && (
            <p role="alert" className="line-clamp-2 text-sm text-destructive-text">
              {error ?? liveError ?? report?.health.error}
            </p>
          )}
          {!(error || liveError || report?.health.error) && connection !== "connected" && (
            <p role="status" className="text-xs text-muted-foreground">
              Reconnecting…
            </p>
          )}
        </div>
        {view !== "coverage" && (
          <>
            <div className="stats-controls">
              <label className="stats-control-range">
                Range
                <select
                  aria-label="Range"
                  className="w-32 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                  value={range}
                  onChange={(event) => {
                    const next = ranges.find((option) => option.key === event.target.value);

                    if (next) dispatch({ type: "SET_RANGE", range: next.key });
                  }}
                >
                  {ranges.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              {view === "overview" && (
                <>
                  <label className="stats-control-group">
                    Group by
                    <select
                      aria-label="Group by"
                      className="w-40 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                      value={groupBy}
                      onChange={(event) => {
                        const next = dimensionSchema.safeParse(event.target.value);

                        if (next.success) setGroupByAtomic(next.data);
                      }}
                    >
                      {dimensions.map((dimension) => (
                        <option key={dimension} value={dimension}>
                          {dimensionLabels[dimension]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="stats-control-search">
                    Search groups
                    <input
                      aria-label="Search groups"
                      type="search"
                      maxLength={200}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                      placeholder={`Search ${dimensionLabels[groupBy].toLowerCase()}…`}
                      value={searchDraft}
                      onChange={(event) => onSearchChange(event.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            {view === "overview" && (
              <nav className="stats-dimension-shortcuts" aria-label="Breakdown dimensions">
                <span>Explore</span>
                {shortcuts.map((dimension) => (
                  <button
                    key={dimension}
                    type="button"
                    aria-pressed={groupBy === dimension}
                    onClick={() => setGroupByAtomic(dimension)}
                  >
                    {dimensionLabels[dimension]}
                  </button>
                ))}
              </nav>
            )}
            <div aria-label="Active filters" className="stats-filters">
              {!filtered && (
                <span className="stats-filters-empty">
                  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M2 3h12L9 8v4l-2 1V8L2 3Z"
                      stroke="currentColor"
                      strokeWidth="1.1"
                      strokeLinejoin="round"
                    />
                  </svg>
                  All agents · all machines
                </span>
              )}
              {dimensions.map((dimension) => {
                const entry = activeFilters[dimension];

                return entry === undefined ? null : (
                  <Button
                    key={dimension}
                    variant="outline"
                    size="sm"
                    aria-label={`Remove ${dimensionLabels[dimension]} filter`}
                    onClick={() => removeFilter(dimension)}
                  >
                    {dimensionLabels[dimension]}: {entry.label} ×
                  </Button>
                );
              })}
              {filtered && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => dispatch({ type: "CLEAR_FILTERS" })}
                >
                  Clear filters
                </Button>
              )}
            </div>
          </>
        )}
        {!report && <StatsSkeleton view={view} />}
        {report && (
          <>
            {view === "overview" && (
              <StatsOverview
                report={report}
                groupBy={snapshot?.groupBy ?? groupBy}
                offset={snapshot?.offset ?? offset}
                loading={loading || !current}
                onFilter={addFilter}
                onPage={(nextOffset) => dispatch({ type: "SET_OFFSET", offset: nextOffset })}
                onOpenChat={(id) => navigate.toThread(id)}
                onFacet={inspectFacet}
              />
            )}
            {view === "speed" && <StatsSpeed report={report} onInspect={inspectSpeed} />}
            {view === "coverage" && (
              <StatsHealth health={report.health} summary={summary ?? report.summary} />
            )}
          </>
        )}
        <div data-testid="stats-footer" className="stats-footer">
          <p
            className="w-72 truncate text-xs text-muted-foreground"
            title={report ? `Updated ${timestamp(report.asOf)} · Local SQLite` : "Local SQLite"}
          >
            {report ? `Updated ${timestamp(report.asOf)} · Local SQLite` : "Local SQLite"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!report || !current}
              onClick={() => {
                if (report) downloadReport(report, groupBy, "csv");
              }}
            >
              Download page CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!report || !current}
              onClick={() => {
                if (report) downloadReport(report, groupBy, "json");
              }}
            >
              Download page JSON
            </Button>
          </div>
        </div>
        <p className="text-[10px] leading-normal text-muted-foreground">
          Page exports contain the selected range, filters and current breakdown page. Unknown
          attribution stays separate.
        </p>
      </main>
    </div>
  );
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "styles",
    mount() {},
  });

  app.slots.navPanel({
    id: "stats",
    title: "Stats",
    icon: "ChartColumn",
    path: "stats",
    component: StatsStyledPanel,
  });
});
