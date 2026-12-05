import { useMemo } from "react";
import { experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { WORK_VIEWS, type WorkView } from "../shared/work-contract";

export const PANEL_PATH = "tasks";

export type TaskViewMode = "list" | "board";

export type WorkRoute = {
  kind: "work";
  view: WorkView;
  who: "me" | "everyone";
  projectId: string | null;
  layout: "board" | "list";
  earlier: boolean;
  itemKey: string | null;
};

export const DEFAULT_WORK_ROUTE: WorkRoute = {
  kind: "work",
  view: "all",
  who: "everyone",
  projectId: null,
  layout: "board",
  earlier: false,
  itemKey: null,
};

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

    return {
      kind: "work",
      view,
      who: values.get("who") === "me" ? "me" : "everyone",
      projectId: values.get("project") || null,
      layout: values.get("layout") === "list" ? "list" : "board",
      earlier: values.get("earlier") === "1",
      itemKey: values.get("item") || null,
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

      if (route.projectId) query.set("project", route.projectId);

      if (route.layout === "list") query.set("layout", "list");

      if (route.earlier) query.set("earlier", "1");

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
