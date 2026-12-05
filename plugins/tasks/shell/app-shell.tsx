import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_matchesShortcutKey as matchesShortcutKey,
  experimental_useScope,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import { useProjects, useWorkSession } from "./data.js";
import { projectsInAppScope } from "./project-scope.js";
import {
  parseTasksRoute,
  useTasksNavigation,
  type ResolvedTasksRoute,
  type TasksNavigation,
  type TasksRoute,
} from "./routes.js";
import { loadViewMode, storeViewMode } from "./view-preference.js";
import { TasksTopbar } from "./topbar.js";
import { ListView } from "../views/list/index.js";
import { WorkView } from "../views/work/view";
import { BoardView } from "../views/board/index.js";
import { DetailView } from "../views/detail/index.js";
import { NewTaskDialog } from "../views/manage/new-task-dialog.js";
import { NewProjectDialog } from "../views/manage/new-project-dialog.js";
import { ManagePanel } from "../views/manage/manage-panel.js";
import { EmptyState } from "../components/empty-state.js";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Icon } from "@/components/ui/icon";
import { TasksRefreshProvider } from "./refresh.js";

const BOARD_MIN_WIDTH = 448;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;

  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable
  );
}

function hasOpenOverlay(): boolean {
  return (
    document.querySelector(
      '[role="dialog"], [role="menu"], [role="listbox"]',
    ) !== null
  );
}

function RouteOutlet({
  route,
  boardUsable,
  scopedProjectIds,
}: {
  route: ResolvedTasksRoute;
  boardUsable: boolean;
  scopedProjectIds?: readonly string[];
}) {
  switch (route.kind) {
    case "work":
      return <WorkView route={route} />;
    case "all":
      return <ListView projectId={null} />;
    case "active":
      return <ListView projectId={null} activeOnly />;
    case "manage":
      return <ManagePanel />;
    case "task":
      return (
        <TaskRouteView
          taskKey={route.taskKey}
          scopedProjectIds={scopedProjectIds}
        />
      );
    case "project":
      return route.view === "board" && boardUsable ? (
        <BoardView projectId={route.projectId} />
      ) : (
        <ListView projectId={route.projectId} />
      );
  }
}

function TaskRouteView({
  taskKey,
  scopedProjectIds,
}: {
  taskKey: string;
  scopedProjectIds?: readonly string[];
}) {
  const navigation = useTasksNavigation();

  const onCanonicalKey = useCallback(
    (canonicalKey: string) => {
      if (canonicalKey.toUpperCase() !== taskKey.toUpperCase()) {
        navigation.go(
          { kind: "task", taskKey: canonicalKey },
          { replace: true },
        );
      }
    },
    [navigation, taskKey],
  );

  return (
    <DetailView
      key={taskKey}
      taskKey={taskKey}
      scopedProjectIds={scopedProjectIds}
      onCanonicalKey={onCanonicalKey}
      onBrowse={() => navigation.go({ kind: "all" })}
    />
  );
}

type LegacyRoute = Exclude<TasksRoute, { kind: "work" }>;

type LegacyResolvedRoute = Exclude<ResolvedTasksRoute, { kind: "work" }>;

function resolveRoute(route: LegacyRoute): LegacyResolvedRoute {
  if (route.kind !== "project") return route;

  return { ...route, view: route.view ?? loadViewMode(route.projectId) };
}

function TasksAppShellContent({
  subPath,
  parsedRoute,
}: {
  subPath: string;
  parsedRoute: LegacyRoute;
}) {
  const unscopedRoute = resolveRoute(parsedRoute);
  const { projectId: appProjectId } = experimental_useScope();
  const projects = useProjects();

  const scopedProjects =
    projects.data === undefined
      ? undefined
      : projectsInAppScope(projects.data, appProjectId);

  const route =
    unscopedRoute.kind === "project" &&
    appProjectId !== null &&
    scopedProjects !== undefined &&
    !scopedProjects.some((project) => project.id === unscopedRoute.projectId)
      ? { kind: "all" as const }
      : unscopedRoute;

  const tasksNavigation = useTasksNavigation();

  const navigation = useMemo<TasksNavigation>(
    () => ({
      go: (target, options) => {
        if (target.kind === "project" && target.view !== null) {
          storeViewMode(target.projectId, target.view);
        }

        tasksNavigation.go(target, options);
      },
    }),
    [tasksNavigation],
  );

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  const mainRef = useRef<HTMLElement>(null);
  const [boardUsable, setBoardUsable] = useState(true);
  useEffect(() => {
    const main = mainRef.current;

    if (!main || typeof ResizeObserver === "undefined") return;

    const update = () => {
      const mainWidth = main.clientWidth;
      setBoardUsable(!(mainWidth > 0 && mainWidth < BOARD_MIN_WIDTH));
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(main);

    return () => observer.disconnect();
  }, []);

  const canManageProjects =
    useWorkSession().data?.capabilities.manageProjects === true;

  const lastBrowseRouteRef = useRef<TasksRoute | null>(null);
  useEffect(() => {
    if (route.kind !== "task") lastBrowseRouteRef.current = route;
    // oxlint-disable-next-line react/exhaustive-deps
  }, [subPath]);

  const backFromTask = () =>
    navigation.go(lastBrowseRouteRef.current ?? { kind: "all" });

  const onTaskRoute = route.kind === "task";
  const backRef = useRef(backFromTask);
  backRef.current = backFromTask;
  useEffect(() => {
    if (!onTaskRoute) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;

      if (isEditableTarget(event.target)) return;

      if (hasOpenOverlay()) return;
      backRef.current();
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onTaskRoute]);

  const noProjects = projects.data !== undefined && projects.data.length === 0;
  const newTaskProjectId = route.kind === "project" ? route.projectId : null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !matchesShortcutKey(event, "c") ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;

      if (event.defaultPrevented || event.repeat) return;

      if (isEditableTarget(event.target)) return;

      if (hasOpenOverlay()) return;
      event.preventDefault();
      setNewTaskOpen(true);
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="relative flex h-full min-h-0 bg-background text-foreground">
      <main ref={mainRef} className="@container flex min-w-0 flex-1 flex-col">
        <TasksTopbar
          route={route}
          projects={scopedProjects}
          pagerScope={
            lastBrowseRouteRef.current === null
              ? null
              : {
                  projectId:
                    lastBrowseRouteRef.current.kind === "project"
                      ? lastBrowseRouteRef.current.projectId
                      : null,
                }
          }
          onNavigate={navigation.go}
          onNewTask={() => setNewTaskOpen(true)}
          onBack={backFromTask}
        />
        <div className="min-h-0 flex-1 overflow-auto">
          {noProjects && route.kind !== "task" && route.kind !== "manage" ? (
            <EmptyState
              icon="ListTodo"
              title="No projects yet"
              description={
                canManageProjects
                  ? "Create a project to start tracking tasks and dispatching work to agents."
                  : "Ask the workspace owner to create a project."
              }
              action={
                canManageProjects ? (
                  <Button size="sm" onClick={() => setNewProjectOpen(true)}>
                    <Icon name="Plus" className="size-3.5" />
                    New project
                  </Button>
                ) : undefined
              }
            />
          ) : appProjectId !== null && projects.data === undefined ? (
            projects.error ? (
              <EmptyState
                icon="AlertCircle"
                tone="error"
                title="Couldn’t load the project scope"
                description={projects.error}
              />
            ) : (
              <Skeleton className="m-4 h-24" />
            )
          ) : (
            <RouteOutlet
              route={route}
              boardUsable={boardUsable}
              scopedProjectIds={
                appProjectId === null
                  ? undefined
                  : scopedProjects?.map((project) => project.id)
              }
            />
          )}
        </div>
      </main>
      <NewTaskDialog
        open={newTaskOpen}
        onOpenChange={setNewTaskOpen}
        projectId={newTaskProjectId}
      />
      {canManageProjects && newProjectOpen ? (
        <NewProjectDialog open onOpenChange={setNewProjectOpen} />
      ) : null}
    </div>
  );
}

export function TasksAppShell({ subPath }: PluginNavPanelProps) {
  const route = parseTasksRoute(subPath);

  return (
    <TasksRefreshProvider>
      {route.kind === "work" ? (
        <RouteOutlet route={route} boardUsable />
      ) : (
        <TasksAppShellContent subPath={subPath} parsedRoute={route} />
      )}
    </TasksRefreshProvider>
  );
}
