import { WorkSidebar } from "../views/work/sidebar";
import { useWorkSummary } from "../views/work/data";
import type { PluginNavPanelProps } from "@omnyo/plugin-sdk/app";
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
        projects={projects.data}
        summaries={summaries.data}
        presets={presets.data}
        activeTasks={activeTasks.data}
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
  const summary = useWorkSummary({ who: route.who, appProjectId: null });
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
