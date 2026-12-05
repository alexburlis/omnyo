import { WorkSidebar } from "../views/work/sidebar";
import { useWorkSummary } from "../views/work/data";
import {
  experimental_useScope,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import {
  useActiveTasks,
  useFolders,
  usePresets,
  useProjects,
  useSidebarSummary,
  useWorkSession,
} from "./data.js";
import { TasksRefreshProvider } from "./refresh.js";
import {
  parseTasksRoute,
  useTasksNavigation,
  type WorkRoute,
  type TasksRoute,
} from "./routes.js";
import { TasksSidebar } from "./sidebar.js";
import { NewProjectDialog } from "../views/manage/new-project-dialog.js";
import { projectsInAppScope } from "./project-scope.js";
import { useState } from "react";

function isAwaitingFirstResult(query: {
  data: unknown;
  error: string | null;
}): boolean {
  return query.data === undefined && query.error === null;
}

function LegacyNavigationPanelContent({
  route,
}: {
  route: Exclude<TasksRoute, WorkRoute>;
}) {
  const navigation = useTasksNavigation();
  const folders = useFolders();
  const projects = useProjects();
  const { projectId: appProjectId } = experimental_useScope();

  const scopedProjects =
    projects.data === undefined
      ? undefined
      : projectsInAppScope(projects.data, appProjectId);

  const summaries = useSidebarSummary();
  const session = useWorkSession();
  const canManageProjects = session.data?.capabilities.manageProjects === true;
  const canManagePresets = session.data?.capabilities.managePresets === true;
  const presets = usePresets({ enabled: canManagePresets });
  const activeTasks = useActiveTasks();
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  return (
    <>
      <TasksSidebar
        route={route}
        canManageProjects={canManageProjects}
        canManagePresets={canManagePresets}
        folders={folders.data}
        projects={scopedProjects}
        summaries={summaries.data?.filter(
          (summary) =>
            appProjectId === null ||
            scopedProjects?.some((project) => project.id === summary.projectId),
        )}
        presets={presets.data}
        activeTasks={activeTasks.data?.filter(
          (task) =>
            appProjectId === null ||
            scopedProjects?.some((project) => project.id === task.projectId),
        )}
        isLoading={
          isAwaitingFirstResult(folders) ||
          isAwaitingFirstResult(projects) ||
          isAwaitingFirstResult(summaries)
        }
        onNavigate={navigation.go}
        onNewProject={() => setNewProjectOpen(true)}
      />
      {canManageProjects && newProjectOpen ? (
        <NewProjectDialog open onOpenChange={setNewProjectOpen} />
      ) : null}
    </>
  );
}

function WorkNavigationPanelContent({ route }: { route: WorkRoute }) {
  const { projectId: appProjectId } = experimental_useScope();
  const summary = useWorkSummary({ who: route.who, appProjectId });
  const session = useWorkSession();
  const navigation = useTasksNavigation();

  return (
    <WorkSidebar
      route={route}
      summary={summary.data}
      session={session.data}
      isLoading={summary.isLoading}
      onNavigate={navigation.go}
    />
  );
}

export function TasksNavigationPanel({ subPath }: PluginNavPanelProps) {
  const route = parseTasksRoute(subPath);

  return (
    <TasksRefreshProvider>
      {route.kind === "work" ? (
        <WorkNavigationPanelContent route={route} />
      ) : (
        <LegacyNavigationPanelContent route={route} />
      )}
    </TasksRefreshProvider>
  );
}
