import { getSettingsRouteIntent } from "@/views/settings-view-split";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { arrayMove } from "@dnd-kit/sortable";
import type { Host } from "@omnyo/domain";
import type { ProjectWithThreadsResponse } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import "@omnyo/shared-ui/icon-extended";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { LIST_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import {
  ResourceContextMenu,
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  type ResourceOverflowMenuItem,
} from "@omnyo/shared-ui/resource-list";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { ProjectPathDialog } from "@/components/dialogs/ProjectPathDialog";
import {
  ProjectDeleteDialog,
  type ProjectDeleteDialogTarget,
} from "@/components/dialogs/ProjectDeleteDialog";
import {
  ProjectRenameDialog,
  type ProjectRenameDialogTarget,
} from "@/components/dialogs/ProjectRenameDialog";
import {
  SettingsBadge,
  SettingsRow,
  SettingsSection,
} from "@/components/ui/settings-section";
import {
  useDeleteProject,
  useReorderProject,
  useUpdateProject,
} from "@/hooks/mutations/project-mutations";
import { selectHosts, useHosts } from "@/hooks/queries/host-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { ErrorDetail } from "@/components/ui/error-detail";
import { formatErrorForDisplay } from "@/lib/http-error";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import { useQuickCreateProject } from "@/hooks/useQuickCreateProject";
import { getSettingsProjectRoutePath } from "@/lib/route-paths";
import {
  SortableSettingsRowList,
  useSortableSettingsRow,
} from "./sortable-settings-rows";

const PROJECTS_SECTION_DESCRIPTION =
  "Repositories Omnyo can work in. Drag to change the order projects appear in the sidebar.";

export function formatGitRemote(url: string): string {
  const sshMatch = /^[^@]+@([^:]+):(.+?)(?:\.git)?$/.exec(url);

  if (sshMatch) return `${sshMatch[1]}/${sshMatch[2]}`;

  try {
    const parsed = new URL(url);

    return `${parsed.host}${parsed.pathname.replace(/\.git$/, "")}`;
  } catch {
    return url;
  }
}

interface ProjectReorderRequest {
  order: string[];
  previousProjectId: string | null;
  nextProjectId: string | null;
}

export function buildProjectReorderRequest(
  ids: readonly string[],
  activeId: string,
  overId: string,
): ProjectReorderRequest | null {
  if (activeId === overId) return null;
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);

  if (from === -1 || to === -1) return null;
  const order = arrayMove([...ids], from, to);

  return {
    order,
    previousProjectId: order[to - 1] ?? null,
    nextProjectId: order[to + 1] ?? null,
  };
}

export function pluralize(count: number, singular: string): string {
  return `${count} ${count === 1 ? singular : `${singular}s`}`;
}

interface ProjectSummary {
  configuredMachineCount: number;
  onlineMachineCount: number;
  totalMachineCount: number;
}

function summarizeMachines(
  project: ProjectWithThreadsResponse,
  hostById: ReadonlyMap<string, Host>,
): ProjectSummary {
  let configuredMachineCount = 0;
  let onlineMachineCount = 0;

  for (const hostId of new Set(
    project.sources.map((source) => source.hostId),
  )) {
    const host = hostById.get(hostId);

    if (!host) continue;
    configuredMachineCount += 1;

    if (host.status === "connected") onlineMachineCount += 1;
  }

  return {
    configuredMachineCount,
    onlineMachineCount,
    totalMachineCount: hostById.size,
  };
}

function machineLabel(summary: ProjectSummary): string {
  if (summary.configuredMachineCount === 0) return "Not set up on any machine";

  if (summary.totalMachineCount <= 1) return "1 machine";

  return `${summary.configuredMachineCount} of ${summary.totalMachineCount} machines`;
}

interface SortableProjectRowProps {
  project: ProjectWithThreadsResponse;
  summary: ProjectSummary;
  dragDisabled: boolean;
  onRename: () => void;
  onDelete: () => void;
}

function SortableProjectRow({
  project,
  summary,
  dragDisabled,
  onRename,
  onDelete,
}: SortableProjectRowProps) {
  const { setNodeRef, style, handle, liftClassName } = useSortableSettingsRow({
    id: project.id,
    disabled: dragDisabled,
    label: project.name,
  });

  const detailPath = getSettingsProjectRoutePath(project.id);

  const remoteLabel =
    project.gitRemoteUrl === null
      ? null
      : formatGitRemote(project.gitRemoteUrl);

  const needsSetup = summary.configuredMachineCount === 0;

  const allOffline =
    summary.configuredMachineCount > 0 && summary.onlineMachineCount === 0;

  const overflowItems: ResourceOverflowMenuItem[] = [
    { label: "Rename", icon: "Edit", onSelect: onRename },
    {
      label: "Delete project",
      icon: "Trash2",
      tone: "destructive",
      onSelect: onDelete,
    },
  ];

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: "Copy project name",
      icon: "Copy",
      onSelect: () =>
        void copyToClipboardWithToast(project.name, {
          successMessage: "Copied project name",
        }),
    },
    ...(remoteLabel !== null
      ? [
          {
            label: "Copy git remote",
            icon: "Link2" as const,
            onSelect: () =>
              void copyToClipboardWithToast(remoteLabel, {
                successMessage: "Copied git remote",
              }),
          },
        ]
      : []),
    { kind: "separator" },
    ...overflowItems,
  ];

  return (
    <SettingsRow
      ref={setNodeRef}
      style={style}
      className={cn("items-start", liftClassName)}
    >
      {handle}
      <ResourceContextMenu label={project.name} items={contextMenuItems}>
        <div
          data-project-row
          className={cn(
            "group -mx-2 flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1.5 hover:bg-state-hover focus-within:bg-state-hover",
            LIST_HOVER_TRANSITION,
          )}
        >
          <Link
            to={detailPath}
            {...getSettingsRouteIntent(detailPath)}
            aria-label={`Open ${project.name} settings`}
            className="min-w-0 flex-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <Icon
                  name="FolderGit"
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {project.name}
                </span>
                {needsSetup ? <SettingsBadge>needs setup</SettingsBadge> : null}
                {allOffline ? <SettingsBadge>offline</SettingsBadge> : null}
              </div>
              <div className="min-w-0 space-y-0.5 text-xs text-subtle-foreground">
                {remoteLabel === null ? (
                  <div className="italic">No git remote</div>
                ) : (
                  <div className="truncate">{remoteLabel}</div>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  <span
                    className={cn(
                      "shrink-0",
                      needsSetup && "text-warning-text",
                    )}
                  >
                    {machineLabel(summary)}
                  </span>
                  <span className="shrink-0">
                    {pluralize(project.threads.length, "thread")}
                  </span>
                </div>
              </div>
            </div>
          </Link>
          <div className="flex shrink-0 items-center gap-1">
            <ResourceOverflowMenu
              label={`${project.name} actions`}
              items={overflowItems}
            />
            <ResourceRowDetailChevron />
          </div>
        </div>
      </ResourceContextMenu>
    </SettingsRow>
  );
}

export function ProjectsSettingsSection() {
  const sidebarNavigationQuery = useSidebarNavigation();
  const hostsQuery = useHosts();
  usePageBackgroundRefresh(
    "settings-projects",
    hostsQuery.isFetching || sidebarNavigationQuery.isFetching,
  );
  const updateProject = useUpdateProject();
  const deleteProject = useDeleteProject();
  const reorderProject = useReorderProject();
  const quickCreateProject = useQuickCreateProject();

  const [renameTarget, setRenameTarget] =
    useState<ProjectRenameDialogTarget | null>(null);

  const [deleteTarget, setDeleteTarget] =
    useState<ProjectDeleteDialogTarget | null>(null);

  const projects = sidebarNavigationQuery.data?.projects;

  const projectIds = useMemo(
    () => projects?.map((project) => project.id) ?? [],
    [projects],
  );

  const hosts = useMemo(
    () => selectHosts(hostsQuery.data, "persistent"),
    [hostsQuery.data],
  );

  const hostById = useMemo(
    () => new Map<string, Host>(hosts.map((host) => [host.id, host])),
    [hosts],
  );

  const dragDisabled = projectIds.length < 2;

  const handleReorder = (activeId: string, overId: string): void => {
    const request = buildProjectReorderRequest(projectIds, activeId, overId);

    if (request === null) return;
    reorderProject.mutate({
      id: activeId,
      previousProjectId: request.previousProjectId,
      nextProjectId: request.nextProjectId,
    });
  };

  return (
    <>
      <SettingsSection
        title="Projects"
        description={PROJECTS_SECTION_DESCRIPTION}
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={!quickCreateProject.isAvailable}
            onClick={quickCreateProject.openCreateDialog}
          >
            <Icon name="Plus" className="size-3.5" />
            Add a project
          </Button>
        }
      >
        {sidebarNavigationQuery.isError ? (
          <div className="space-y-1.5" role="alert">
            <p className="text-sm text-destructive-text">
              Couldn't load your projects.
            </p>
            <ErrorDetail
              text={formatErrorForDisplay(
                sidebarNavigationQuery.error,
                "No error message returned.",
              )}
            />
          </div>
        ) : projects === undefined ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : projects.length === 0 ? (
          <p className="text-sm text-subtle-foreground">
            No projects yet. Add a project to start running threads in a
            repository.
          </p>
        ) : (
          <SortableSettingsRowList
            ids={projectIds}
            disabled={dragDisabled}
            onReorder={handleReorder}
          >
            {projects.map((project) => (
              <SortableProjectRow
                key={project.id}
                project={project}
                summary={summarizeMachines(project, hostById)}
                dragDisabled={dragDisabled}
                onRename={() => {
                  updateProject.reset();
                  setRenameTarget({
                    id: project.id,
                    currentName: project.name,
                  });
                }}
                onDelete={() => {
                  deleteProject.reset();
                  setDeleteTarget({ id: project.id, name: project.name });
                }}
              />
            ))}
          </SortableSettingsRowList>
        )}
      </SettingsSection>

      <ProjectPathDialog
        target={quickCreateProject.projectPathDialog.target}
        pending={false}
        platform={quickCreateProject.platform}
        hostId={quickCreateProject.hostId}
        hostName={quickCreateProject.hostName}
        hosts={quickCreateProject.hosts}
        onOpenChange={quickCreateProject.projectPathDialog.onOpenChange}
        onSubmit={quickCreateProject.submitProjectPath}
      />

      <ProjectRenameDialog
        target={renameTarget}
        pending={false}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        onRename={(projectId, name) => {
          setRenameTarget(null);
          updateProject.mutate({ id: projectId, name });
        }}
      />

      <ProjectDeleteDialog
        target={deleteTarget}
        pending={false}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        onDelete={(projectId) => {
          setDeleteTarget(null);
          deleteProject.mutate(projectId);
        }}
      />
    </>
  );
}
