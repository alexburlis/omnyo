import { useCallback, useMemo } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  experimental_useScope,
  experimental_useSidebarThreads,
  type ExperimentalPluginNavPanelSidebarProps,
} from "@omnyo/plugin-sdk/app";
import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasLoadingSkeleton } from "./loading-skeleton";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import { LOCAL_OWNER, type AccessListEntry } from "../access-contract";
import { useCanvasList, useCanvasViewerState, useWorkspaceName } from "./access-data";
import { describeAudience, teamPhrase } from "./share-model";
import { projectPath, readProjectRoute } from "./project-route";

export type CanvasViewer = NonNullable<ReturnType<typeof useCanvasViewerState>["value"]>;

export interface CanvasGroups {
  mine: AccessListEntry[];
  team: AccessListEntry[];
  shared: AccessListEntry[];
}

export function groupCanvases({
  viewer,
  entries,
  ownerProjects,
}: {
  viewer: CanvasViewer | null;
  entries: readonly AccessListEntry[];
  ownerProjects: readonly { id: string; name: string }[];
}): CanvasGroups {
  if (!viewer) return { mine: [], team: [], shared: [] };
  const own = entries.filter((entry) => entry.ownerUserId === viewer.userId);

  const mine =
    viewer.userId === LOCAL_OWNER
      ? ownerProjects.map(
          (project) =>
            own.find((entry) => entry.projectId === project.id) ?? {
              projectId: project.id,
              projectName: project.name,
              ownerUserId: viewer.userId,
              ownerName: null,
              visibility: "private" as const,
              teamLevel: "edit" as const,
              peopleCount: 1,
              level: "owner" as const,
            },
        )
      : [...own];

  const ids = new Set(mine.map((entry) => entry.projectId));

  for (const entry of own)
    if (!ids.has(entry.projectId)) {
      mine.push(entry);
      ids.add(entry.projectId);
    }

  const others = entries.filter((entry) => entry.ownerUserId !== viewer.userId);

  return {
    mine,
    team: others.filter((entry) => entry.visibility === "team"),
    shared: others.filter((entry) => entry.visibility === "people"),
  };
}

export function canvasListForScope(
  entries: readonly AccessListEntry[],
  projectId: string | null,
): readonly AccessListEntry[] {
  return projectId === null ? entries : entries.filter((entry) => entry.projectId === projectId);
}

export function useCanvasGroups() {
  const { projectId } = experimental_useScope();
  const viewerState = useCanvasViewerState();
  const viewer = viewerState.value;
  const { entries, error, reload } = useCanvasList();
  const teamName = useWorkspaceName();

  const { projects } = experimental_useSidebarThreads({
    experimental_lifecycles: ["active", "shelved"],
  });

  const navigate = experimental_useAppNavigate();

  const groups = useMemo(() => {
    const ownerProjects = viewer?.userId === LOCAL_OWNER ? projects : [];

    return groupCanvases({
      viewer,
      entries: canvasListForScope(entries ?? [], projectId),
      ownerProjects:
        projectId === null
          ? ownerProjects
          : ownerProjects.filter((project) => project.id === projectId),
    });
  }, [viewer, entries, projects, projectId]);

  const open = useCallback(
    (projectId: string) => {
      navigate.toPluginPanel("p", { subPath: projectPath(projectId) });
    },
    [navigate],
  );

  return {
    viewer,
    groups,
    teamName,
    error: viewerState.error ?? error,
    reload: () => {
      if (viewerState.error) viewerState.reload();
      reload();
    },
    loading: viewer === null || entries === null,
    open,
  };
}

export function CanvasSidebarView({
  groups,
  teamName,
  activeProjectId,
  error,
  onOpen,
  onRetry,
  density = "sidebar",
  loading = false,
}: {
  groups: CanvasGroups;
  teamName: string | null;
  activeProjectId: string | null;
  error: string | null;
  onOpen: (projectId: string) => void;
  onRetry: () => void;
  density?: "sidebar" | "page";
  loading?: boolean;
}) {
  const headings = [
    { key: "mine", label: "Mine", icon: "Lock" },
    { key: "team", label: teamPhrase(teamName), icon: "Users" },
    { key: "shared", label: "Shared with me", icon: "UserRound" },
  ] as const;

  const empty = !groups.mine.length && !groups.team.length && !groups.shared.length;

  return (
    <div
      className={density === "page" ? "mx-auto w-full max-w-3xl space-y-6 p-6" : "space-y-5 p-3"}
    >
      {error ? (
        <LoadError
          title="Couldn't load canvases."
          message={error}
          onRetry={onRetry}
          retryLabel="Try again"
        />
      ) : loading ? (
        <CanvasLoadingSkeleton label="canvases" variant="list" />
      ) : empty ? (
        <p className="text-sm text-muted-foreground">Nothing is shared with you yet.</p>
      ) : null}
      {headings.map((group) =>
        groups[group.key].length ? (
          <section key={group.key} aria-label={group.label}>
            <h2 className="mb-1 flex items-center gap-2 px-2 text-xs font-semibold text-muted-foreground">
              <Icon name={group.icon} className="size-3.5" aria-hidden />
              <span>{group.label}</span>
              <span className="ml-auto tabular-nums">{groups[group.key].length}</span>
            </h2>
            <div className="space-y-1">
              {groups[group.key].map((entry) => {
                const label =
                  group.key === "mine"
                    ? describeAudience(entry, teamName).label
                    : group.key === "team"
                      ? entry.level === "edit" || entry.level === "owner"
                        ? "Can edit"
                        : "Can view"
                      : `${entry.peopleCount} people`;

                return (
                  <ResourceContextMenu
                    key={entry.projectId}
                    label={entry.projectName ?? entry.projectId}
                    items={[
                      {
                        label: "Open canvas",
                        icon: "ArrowUpRight",
                        onSelect: () => onOpen(entry.projectId),
                      },
                      {
                        label: "Copy canvas name",
                        icon: "Copy",
                        onSelect: () =>
                          void experimental_copyToClipboard({
                            text: entry.projectName ?? entry.projectId,
                          }),
                      },
                    ]}
                  >
                    <button
                      type="button"
                      aria-current={activeProjectId === entry.projectId ? "page" : undefined}
                      className={`flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-state-hover ${activeProjectId === entry.projectId ? "bg-state-active" : ""}`}
                      onClick={() => onOpen(entry.projectId)}
                    >
                      <Icon
                        name="GridView"
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {entry.projectName ?? entry.projectId}
                        </span>
                        {group.key === "shared" ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            from {entry.ownerName ?? entry.ownerUserId}
                          </span>
                        ) : null}
                        <span className="block text-xs text-muted-foreground">{label}</span>
                      </span>
                    </button>
                  </ResourceContextMenu>
                );
              })}
            </div>
          </section>
        ) : null,
      )}
    </div>
  );
}

export function CanvasSidebar({ subPath, onNavigate }: ExperimentalPluginNavPanelSidebarProps) {
  const state = useCanvasGroups();

  return (
    <CanvasSidebarView
      groups={state.groups}
      teamName={state.teamName}
      activeProjectId={readProjectRoute(subPath).projectId || null}
      error={state.error}
      loading={state.loading}
      onRetry={state.reload}
      onOpen={(projectId) => {
        state.open(projectId);
        onNavigate();
      }}
    />
  );
}
