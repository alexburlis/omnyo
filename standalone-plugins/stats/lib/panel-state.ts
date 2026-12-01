import {
  assertNever,
  dimensions,
  type Dimension,
  type Filters,
  type Report,
  type ReportInput,
  type SpeedGroup,
  type Summary,
} from "../contract";

export type StyleLoadState =
  | { kind: "loading"; pluginId: string }
  | { kind: "ready"; pluginId: string }
  | { kind: "failed"; pluginId: string; error: Error };

export function resolveStyleLoadState(state: StyleLoadState, pluginId: string): StyleLoadState {
  return state.pluginId === pluginId ? state : { kind: "loading", pluginId };
}

export interface ActiveFilter {
  key: string;
  label: string;
}

export type ActiveFilters = Partial<Record<Dimension, ActiveFilter>>;

export interface QueryState {
  range: ReportInput["range"];
  groupBy: Dimension;
  activeFilters: ActiveFilters;
  offset: number;
  searchDraft: string;
  search: string;
}

export interface ReportSnapshot {
  key: string;
  report: Report;
  groupBy: Dimension;
  offset: number;
}

export type ReportLoadState =
  | { kind: "initial_loading" }
  | { kind: "initial_failed"; error: string }
  | { kind: "ready"; snapshot: ReportSnapshot; error: string | null }
  | { kind: "reloading"; snapshot: ReportSnapshot; error: string | null };

export type CoalesceMode = "summary" | "report";

export type CoalescerState<TTimer = ReturnType<typeof setTimeout>> =
  | { kind: "idle" }
  | { kind: "scheduled"; mode: CoalesceMode; timer: TTimer }
  | { kind: "deferred_hidden"; mode: CoalesceMode };

export interface StatsPanelState {
  query: QueryState;
  load: ReportLoadState;
  summary: Summary | null;
  liveError: string | null;
}

export type StatsPanelAction =
  | { type: "SET_RANGE"; range: ReportInput["range"] }
  | { type: "SET_GROUP_BY"; groupBy: Dimension }
  | { type: "SET_OFFSET"; offset: number }
  | { type: "SET_SEARCH_DRAFT"; searchDraft: string }
  | { type: "COMMIT_SEARCH" }
  | { type: "ADD_FILTER"; dimension: Dimension; key: string; label: string }
  | { type: "REMOVE_FILTER"; dimension: Dimension }
  | { type: "CLEAR_FILTERS" }
  | { type: "INSPECT_SPEED"; group: SpeedGroup }
  | { type: "INSPECT_FACET"; dimension: Dimension; key: string; label: string }
  | { type: "REPORT_LOAD_STARTED" }
  | { type: "REPORT_LOADED"; snapshot: ReportSnapshot }
  | { type: "REPORT_LOAD_FAILED"; error: string }
  | { type: "SUMMARY_LOADED"; summary: Summary }
  | { type: "SUMMARY_FAILED"; error: string }
  | { type: "REFRESH_FAILED"; error: string };

export const initialStatsPanelState: StatsPanelState = {
  query: {
    range: "day",
    groupBy: "model",
    activeFilters: {},
    offset: 0,
    searchDraft: "",
    search: "",
  },
  load: { kind: "initial_loading" },
  summary: null,
  liveError: null,
};

function parseRole(value: string): Filters["chatRole"] {
  if (value === "main" || value === "subagent" || value === "unknown") return value;

  return undefined;
}

export function toFilters(activeFilters: ActiveFilters): Filters {
  const result: Filters = {};

  for (const dimension of dimensions) {
    const entry = activeFilters[dimension];

    if (entry === undefined) continue;

    if (dimension === "chatRole" || dimension === "agentRole") {
      const role = parseRole(entry.key);

      if (role !== undefined) result[dimension] = role;
    } else {
      result[dimension] = entry.key;
    }
  }

  return result;
}

export function queryInput(query: QueryState): ReportInput {
  return {
    range: query.range,
    groupBy: query.groupBy,
    filters: toFilters(query.activeFilters),
    offset: query.offset,
    limit: 50,
    search: query.search,
  };
}

export function isReportLoading(load: ReportLoadState): boolean {
  switch (load.kind) {
    case "initial_loading":
    case "reloading":
      return true;

    case "initial_failed":
    case "ready":
      return false;

    default:
      return assertNever(load);
  }
}

export function reportSnapshot(load: ReportLoadState): ReportSnapshot | null {
  switch (load.kind) {
    case "ready":
    case "reloading":
      return load.snapshot;

    case "initial_loading":
    case "initial_failed":
      return null;

    default:
      return assertNever(load);
  }
}

export function reportError(load: ReportLoadState): string | null {
  switch (load.kind) {
    case "initial_failed":
    case "ready":
    case "reloading":
      return load.error;

    case "initial_loading":
      return null;

    default:
      return assertNever(load);
  }
}

export function mergeCoalesceMode(left: CoalesceMode, right: CoalesceMode): CoalesceMode {
  return left === "report" || right === "report" ? "report" : "summary";
}

export function deferHiddenCoalescer<TTimer>(
  state: CoalescerState<TTimer>,
  requestedMode: CoalesceMode,
  cancelTimer: (timer: TTimer) => void,
): CoalescerState<TTimer> {
  switch (state.kind) {
    case "idle":
      return { kind: "deferred_hidden", mode: requestedMode };

    case "deferred_hidden":
      return { kind: "deferred_hidden", mode: mergeCoalesceMode(state.mode, requestedMode) };

    case "scheduled":
      cancelTimer(state.timer);

      return { kind: "deferred_hidden", mode: mergeCoalesceMode(state.mode, requestedMode) };

    default:
      return assertNever(state);
  }
}

export function scheduleVisibleCoalescer<TTimer>(
  state: CoalescerState<TTimer>,
  requestedMode: CoalesceMode,
  startTimer: () => TTimer,
): CoalescerState<TTimer> {
  switch (state.kind) {
    case "idle":
      return { kind: "scheduled", mode: requestedMode, timer: startTimer() };

    case "deferred_hidden":
      return {
        kind: "scheduled",
        mode: mergeCoalesceMode(state.mode, requestedMode),
        timer: startTimer(),
      };

    case "scheduled":
      return {
        kind: "scheduled",
        mode: mergeCoalesceMode(state.mode, requestedMode),
        timer: state.timer,
      };

    default:
      return assertNever(state);
  }
}

function transitionLoadStarted(load: ReportLoadState): ReportLoadState {
  switch (load.kind) {
    case "initial_loading":
    case "initial_failed":
      return { kind: "initial_loading" };

    case "ready":
    case "reloading":
      return { kind: "reloading", snapshot: load.snapshot, error: load.error };

    default:
      return assertNever(load);
  }
}

function transitionLoadFailed(load: ReportLoadState, error: string): ReportLoadState {
  switch (load.kind) {
    case "initial_loading":
    case "initial_failed":
      return { kind: "initial_failed", error };

    case "ready":
    case "reloading":
      return { kind: "ready", snapshot: load.snapshot, error };

    default:
      return assertNever(load);
  }
}

function latestSummary(current: Summary | null, next: Summary): Summary {
  return !current || current.asOf <= next.asOf ? next : current;
}

export function statsPanelReducer(
  state: StatsPanelState,
  action: StatsPanelAction,
): StatsPanelState {
  switch (action.type) {
    case "SET_RANGE":
      return {
        ...state,
        query: { ...state.query, range: action.range, offset: 0 },
      };

    case "SET_GROUP_BY":
      return {
        ...state,
        query: {
          ...state.query,
          groupBy: action.groupBy,
          offset: 0,
          searchDraft: "",
          search: "",
        },
      };

    case "SET_OFFSET":
      return {
        ...state,
        query: { ...state.query, offset: action.offset },
      };

    case "SET_SEARCH_DRAFT":
      return {
        ...state,
        query: { ...state.query, searchDraft: action.searchDraft },
      };

    case "COMMIT_SEARCH": {
      const nextSearch = state.query.searchDraft.trim();

      if (state.query.search === nextSearch && state.query.offset === 0) return state;

      return {
        ...state,
        query: { ...state.query, search: nextSearch, offset: 0 },
      };
    }

    case "ADD_FILTER":
      return {
        ...state,
        query: {
          ...state.query,
          activeFilters: {
            ...state.query.activeFilters,
            [action.dimension]: { key: action.key, label: action.label },
          },
          offset: 0,
          searchDraft: "",
          search: "",
        },
      };

    case "REMOVE_FILTER": {
      const nextFilters: ActiveFilters = { ...state.query.activeFilters };
      delete nextFilters[action.dimension];

      return {
        ...state,
        query: { ...state.query, activeFilters: nextFilters, offset: 0 },
      };
    }

    case "CLEAR_FILTERS":
      return {
        ...state,
        query: { ...state.query, activeFilters: {}, offset: 0 },
      };

    case "INSPECT_SPEED":
      return {
        ...state,
        query: {
          ...state.query,
          activeFilters: {
            ...state.query.activeFilters,
            provider: { key: action.group.provider, label: action.group.provider },
            model: { key: action.group.model, label: action.group.model },
            effort: { key: action.group.effort, label: action.group.effort },
            mode: { key: action.group.mode, label: action.group.mode },
          },
          groupBy: "model",
          offset: 0,
          searchDraft: "",
          search: "",
        },
      };

    case "INSPECT_FACET":
      return {
        ...state,
        query: {
          ...state.query,
          activeFilters: {
            ...state.query.activeFilters,
            [action.dimension]: { key: action.key, label: action.label },
          },
          groupBy: action.dimension,
          offset: 0,
          searchDraft: "",
          search: "",
        },
      };

    case "REPORT_LOAD_STARTED":
      return {
        ...state,
        load: transitionLoadStarted(state.load),
      };

    case "REPORT_LOADED":
      return {
        ...state,
        load: { kind: "ready", snapshot: action.snapshot, error: null },
        summary: latestSummary(state.summary, action.snapshot.report.summary),
        liveError: null,
      };

    case "REPORT_LOAD_FAILED":
    case "REFRESH_FAILED":
      return {
        ...state,
        load: transitionLoadFailed(state.load, action.error),
      };

    case "SUMMARY_LOADED":
      return {
        ...state,
        summary: latestSummary(state.summary, action.summary),
        liveError: null,
      };

    case "SUMMARY_FAILED":
      return {
        ...state,
        liveError: action.error,
      };

    default:
      return assertNever(action);
  }
}
