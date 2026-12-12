import {
  WorkSidebar,
  type WorkSidebarMilestoneActions,
} from "../views/work/sidebar";
import { useWorkSummary } from "../views/work/data";
import { MILESTONE_COPY } from "../views/work/copy";
import { useNowTick } from "../views/activity/time";
import {
  experimental_useScope,
  experimental_useErrorReporter,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import {
  useActiveTasks,
  useFolders,
  usePresets,
  useProjects,
  useSidebarSummary,
  useTasksRpc,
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
import { useMemo, useState } from "react";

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
  const rpc = useTasksRpc();
  const reportError = experimental_useErrorReporter();
  const now = useNowTick();
  const refreshSummary = summary.refresh;

  const milestoneActions = useMemo<WorkSidebarMilestoneActions>(
    () => ({
      create: async (projectId, fields) => {
        await rpc.call("createMilestone", { projectId, ...fields });
        refreshSummary();
      },
      update: async (milestoneId, fields) => {
        await rpc.call("updateMilestone", { milestoneId, ...fields });
        refreshSummary();
      },
      remove: async (milestoneId) => {
        await rpc.call("deleteMilestone", { milestoneId });
        refreshSummary();
      },
      load: async (projectId, milestoneId) => {
        const { milestones } = await rpc.call(
          "listMilestones",
          { projectId },
          { pageLoad: true },
        );

        const milestone = milestones.find((entry) => entry.id === milestoneId);

        if (!milestone)
          throw reportError(
            "listMilestones",
            new Error(MILESTONE_COPY.missing),
          );

        return {
          name: milestone.name,
          description: milestone.description,
          targetDate: milestone.targetDate,
        };
      },
    }),
    [rpc, refreshSummary, reportError],
  );

  return (
    <WorkSidebar
      route={route}
      summary={summary.data}
      session={session.data}
      isLoading={summary.data === undefined && summary.error === null}
      summaryRead={summary}
      sessionRead={session}
      onNavigate={navigation.go}
      milestoneActions={milestoneActions}
      now={now}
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
