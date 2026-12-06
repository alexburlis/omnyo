import { useCallback, useState } from "react";
import {
  WORK_WINDOW_DAYS,
  type WorkStage,
  type WorkView,
  type WorkWindowDays,
} from "../../shared/work-contract";
import { WORK_STAGES } from "../../work/stage";
import {
  ACTIVE_STAGES,
  EARLIER_STAGES,
  type WorkDensity,
  type WorkSort,
} from "./model";

/** One document holds every Work view's Display settings for this device. */
export const WORK_VIEW_PREFERENCES_KEY = "tasks:work-view-preferences";

const WORK_VIEW_PREFERENCES_VERSION = 1 as const;

/** Sort and density were single device-wide values before per-view settings. */
const LEGACY_SORT_KEY = "tasks:work-sort";

const LEGACY_DENSITY_KEY = "tasks:work-density";

export const WORK_GROUPINGS = [
  "none",
  "milestone",
  "project",
  "owner",
] as const;

export type WorkGrouping = (typeof WORK_GROUPINGS)[number];

/** How far back Merged and Live reach, in days; `null` shows everything. */
export const WORK_WINDOWS = WORK_WINDOW_DAYS;

export type { WorkWindowDays };

export interface WorkViewPreference {
  /** Visible stages, always in board order and never empty. */
  stages: WorkStage[];
  grouping: WorkGrouping;
  sort: WorkSort;
  density: WorkDensity;
  windowDays: WorkWindowDays;
}

export interface WorkViewScope {
  view: WorkView;
  projectId: string | null;
  milestoneId?: string | null;
}

export function workViewKey({
  view,
  projectId,
  milestoneId,
}: WorkViewScope): string {
  if (milestoneId) return `${view}/milestone:${milestoneId}`;

  if (projectId) return `${view}/project:${projectId}`;

  return view;
}

function inBoardOrder(stages: readonly WorkStage[]): WorkStage[] {
  return WORK_STAGES.filter((stage) => stages.includes(stage));
}

function defaultStages(view: WorkView): WorkStage[] {
  if (view === "everything") return [...WORK_STAGES];

  if (view === "backlog") return [...EARLIER_STAGES];

  if (view === "all" || view === "needs_review") return [...ACTIVE_STAGES];

  return [view];
}

export function defaultWorkViewPreference(view: WorkView): WorkViewPreference {
  return {
    stages: defaultStages(view),
    grouping: "none",
    sort: "priority",
    density: "comfortable",
    windowDays: view === "everything" ? null : 7,
  };
}

/** Switches one stage on or off; the last visible stage stays on. */
export function toggleStage(
  preference: WorkViewPreference,
  stage: WorkStage,
): WorkViewPreference {
  const shown = preference.stages.includes(stage);

  if (shown && preference.stages.length === 1) return preference;

  return {
    ...preference,
    stages: shown
      ? preference.stages.filter((entry) => entry !== stage)
      : inBoardOrder([...preference.stages, stage]),
  };
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

interface StoredDocument {
  views: Record<string, unknown>;
  newer: boolean;
}

function readDocument(): StoredDocument {
  const raw = read(WORK_VIEW_PREFERENCES_KEY);

  if (raw === null) return { views: {}, newer: false };

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return { views: {}, newer: false };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return { views: {}, newer: false };

  const { version, views } = parsed as { version?: unknown; views?: unknown };

  if (typeof version === "number" && version > WORK_VIEW_PREFERENCES_VERSION)
    return { views: {}, newer: true };

  return {
    views:
      views !== null && typeof views === "object" && !Array.isArray(views)
        ? (views as Record<string, unknown>)
        : {},
    newer: false,
  };
}

function withLegacyDefaults(view: WorkView): WorkViewPreference {
  return {
    ...defaultWorkViewPreference(view),
    sort: read(LEGACY_SORT_KEY) === "recent" ? "recent" : "priority",
    density: read(LEGACY_DENSITY_KEY) === "compact" ? "compact" : "comfortable",
  };
}

/** Keeps every saved value that is still valid and defaults the rest. */
function parsePreference(
  value: unknown,
  fallback: WorkViewPreference,
): WorkViewPreference {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return fallback;

  const saved = value as Record<string, unknown>;

  const stages = Array.isArray(saved.stages)
    ? WORK_STAGES.filter((stage) => (saved.stages as unknown[]).includes(stage))
    : [];

  return {
    stages: stages.length > 0 ? stages : fallback.stages,
    grouping:
      WORK_GROUPINGS.find((grouping) => grouping === saved.grouping) ?? "none",
    sort: saved.sort === "recent" ? "recent" : "priority",
    density: saved.density === "compact" ? "compact" : "comfortable",
    windowDays:
      saved.windowDays === 7 ||
      saved.windowDays === 30 ||
      saved.windowDays === null
        ? saved.windowDays
        : fallback.windowDays,
  };
}

export function loadWorkViewPreference(
  key: string,
  view: WorkView,
): WorkViewPreference {
  const saved = readDocument().views[key];

  return saved === undefined
    ? withLegacyDefaults(view)
    : parsePreference(saved, defaultWorkViewPreference(view));
}

function writeViews(change: (views: Record<string, unknown>) => void): void {
  const document = readDocument();

  // INVARIANT: a document from a newer version is never rewritten by an older client.
  if (document.newer) return;

  const views = { ...document.views };

  change(views);

  try {
    localStorage.setItem(
      WORK_VIEW_PREFERENCES_KEY,
      JSON.stringify({ version: WORK_VIEW_PREFERENCES_VERSION, views }),
    );
  } catch {
    // INVARIANT: a refused write costs only the saved settings; the board keeps working.
    return;
  }
}

export function storeWorkViewPreference(
  key: string,
  preference: WorkViewPreference,
): void {
  writeViews((views) => {
    views[key] = { ...preference, stages: inBoardOrder(preference.stages) };
  });
}

export function resetWorkViewPreference(key: string): void {
  writeViews((views) => {
    delete views[key];
  });
}

export interface WorkViewPreferenceState {
  preference: WorkViewPreference;
  change: (preference: WorkViewPreference) => void;
  reset: () => void;
}

/** One view's Display settings, reloaded when the route moves to another view or scope. */
export function useWorkViewPreference(
  scope: WorkViewScope,
): WorkViewPreferenceState {
  const key = workViewKey(scope);
  const { view } = scope;

  const [state, setState] = useState(() => ({
    key,
    preference: loadWorkViewPreference(key, view),
  }));

  let current = state;

  if (state.key !== key) {
    current = { key, preference: loadWorkViewPreference(key, view) };
    setState(current);
  }

  const change = useCallback(
    (preference: WorkViewPreference) => {
      storeWorkViewPreference(key, preference);
      setState({ key, preference });
    },
    [key],
  );

  const reset = useCallback(() => {
    resetWorkViewPreference(key);
    setState({ key, preference: defaultWorkViewPreference(view) });
  }, [key, view]);

  return { preference: current.preference, change, reset };
}
