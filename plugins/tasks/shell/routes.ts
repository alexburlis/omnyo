import { useMemo } from "react";
import { experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { TASK_PRIORITIES } from "../shared/contract";
import { WORK_VIEWS, type WorkView } from "../shared/work-contract";
import {
  EMPTY_FILTERS,
  WORK_SIGNAL_FILTERS,
  type WorkFilters,
} from "../views/work/model";

export const PANEL_PATH = "tasks";

export type TaskViewMode = "list" | "board";

export type WorkRoute = {
  kind: "work";
  view: WorkView;
  who: "me" | "everyone";
  projectId: string | null;
  /** Always paired with `projectId`; a milestone without its project is dropped. */
  milestoneId: string | null;
  layout: "board" | "list";
  filters: WorkFilters;
  itemKey: string | null;
  finding?: string;
  linear?: string;
};

export const DEFAULT_WORK_ROUTE: WorkRoute = {
  kind: "work",
  view: "all",
  who: "everyone",
  projectId: null,
  milestoneId: null,
  layout: "board",
  filters: EMPTY_FILTERS,
  itemKey: null,
};

/** Compact filter params: comma-separated values, one param per filter group. */
const FILTER_PARAMS = {
  owners: "owner",
  priorities: "priority",
  signals: "signal",
  milestones: "ms",
} as const satisfies Record<keyof WorkFilters, string>;

const MAX_FILTER_VALUES = 50;

const MAX_FILTER_VALUE_LENGTH = 200;

function listParam(values: URLSearchParams, name: string): string[] {
  const raw = values.get(name);

  if (!raw) return [];

  return [
    ...new Set(
      raw
        .split(",")
        .map((value) => value.trim())
        .filter(
          (value) =>
            value.length > 0 && value.length <= MAX_FILTER_VALUE_LENGTH,
        ),
    ),
  ].slice(0, MAX_FILTER_VALUES);
}

function oneOf<Value extends string>(
  allowed: readonly Value[],
  values: readonly string[],
): Value[] {
  return allowed.filter((value) => values.includes(value));
}

export function parseWorkFilters(values: URLSearchParams): WorkFilters {
  return {
    owners: listParam(values, FILTER_PARAMS.owners),
    priorities: oneOf(
      TASK_PRIORITIES,
      listParam(values, FILTER_PARAMS.priorities),
    ),
    signals: oneOf(
      WORK_SIGNAL_FILTERS,
      listParam(values, FILTER_PARAMS.signals),
    ),
    milestones: listParam(values, FILTER_PARAMS.milestones),
  };
}

export type TasksRoute =
  | WorkRoute
  | { kind: "all" }
  | { kind: "active" }
  | { kind: "manage" }
  | { kind: "project"; projectId: string; view: TaskViewMode | null }
  | { kind: "task"; taskKey: string };

export type ResolvedTasksRoute =
  | Exclude<TasksRoute, { kind: "project" }>
  | { kind: "project"; projectId: string; view: TaskViewMode };

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseTasksRoute(rawSubPath: string): TasksRoute {
  const subPath = rawSubPath.split("/").map(decodeSegment).join("/");
  const queryIndex = subPath.indexOf("?");
  const path = queryIndex === -1 ? subPath : subPath.slice(0, queryIndex);
  const query = queryIndex === -1 ? "" : subPath.slice(queryIndex + 1);
  const segments = path.split("/").filter((segment) => segment.length > 0);
  const head = segments[0];

  if (head === undefined) return { ...DEFAULT_WORK_ROUTE };

  if (head === "work") {
    const values = new URLSearchParams(query);
    const view = WORK_VIEWS.find((view) => view === segments[1]) ?? "all";
    const projectId = values.get("project") || null;

    return {
      kind: "work",
      view,
      who: values.get("who") === "me" ? "me" : "everyone",
      projectId,
      milestoneId: projectId === null ? null : values.get("milestone") || null,
      layout: values.get("layout") === "list" ? "list" : "board",
      filters: parseWorkFilters(values),
      itemKey: values.get("item") || null,
      ...(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        values.get("linear") ?? "",
      ) && {
        linear: values.get("linear")!,
      }),
      ...(/^[a-f0-9]{40}[.][a-f0-9]{64}$/.test(values.get("finding") ?? "") && {
        finding: values.get("finding")!,
      }),
    };
  }

  if (head === "all") return { kind: "all" };

  if (head === "active") return { kind: "active" };

  if (head === "manage") return { kind: "manage" };

  if (head === "task") {
    const taskKey = segments[1];

    if (taskKey !== undefined) return { kind: "task", taskKey };

    return { kind: "all" };
  }

  const view = new URLSearchParams(query).get("view");

  return {
    kind: "project",
    projectId: head,
    view: view === "board" || view === "list" ? view : null,
  };
}

export function tasksRouteToSubPath(route: TasksRoute): string {
  switch (route.kind) {
    case "work": {
      const query = new URLSearchParams();

      if (route.who === "me") query.set("who", "me");

      if (route.projectId) {
        query.set("project", route.projectId);

        if (route.milestoneId) query.set("milestone", route.milestoneId);
      }

      if (route.layout === "list") query.set("layout", "list");

      for (const key of Object.keys(FILTER_PARAMS) as Array<keyof WorkFilters>)
        if (route.filters[key].length > 0)
          query.set(FILTER_PARAMS[key], route.filters[key].join(","));

      if (route.finding) query.set("finding", route.finding);

      if (route.linear) query.set("linear", route.linear);

      if (route.itemKey) query.set("item", route.itemKey);
      const search = query.toString();

      return `work/${route.view}${search ? `?${search}` : ""}`;
    }

    case "all":
      return "all";
    case "active":
      return "active";
    case "manage":
      return "manage";
    case "task":
      return `task/${route.taskKey}`;
    case "project":
      return route.view === null
        ? route.projectId
        : `${route.projectId}?view=${route.view}`;
  }
}

export interface TasksNavigation {
  go: (route: TasksRoute, options?: { replace?: boolean }) => void;
}

export function useTasksNavigation(): TasksNavigation {
  const navigate = experimental_useAppNavigate();

  return useMemo(
    () => ({
      go: (route, options) => {
        navigate.toPluginPanel(PANEL_PATH, {
          subPath: tasksRouteToSubPath(route),
          ...(options?.replace ? { replace: true } : {}),
        });
      },
    }),
    [navigate],
  );
}
