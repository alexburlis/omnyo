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
import { parseTasksRoute, useTasksNavigation } from "./routes.js";
import { TasksSidebar } from "./sidebar.js";
import { NewProjectDialog } from "../views/manage/new-project-dialog.js";
import { useState } from "react";

function isAwaitingFirstResult(query: {
  data: unknown;
  error: string | null;
}): boolean {
  return query.data === undefined && query.error === null;
}

function TasksNavigationPanelContent({ subPath }: PluginNavPanelProps) {
  const route = parseTasksRoute(subPath);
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

export function TasksNavigationPanel(props: PluginNavPanelProps) {
  return (
    <TasksRefreshProvider>
      <TasksNavigationPanelContent {...props} />
    </TasksRefreshProvider>
  );
}
