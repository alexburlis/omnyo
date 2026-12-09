import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasLoadingSkeleton } from "./loading-skeleton";
import { LOCAL_OWNER } from "../access-contract";
import { useCanvasViewer } from "./access-data";
import { ProjectBoardRow } from "./project-board-row";
import { projectPath } from "./project-route";
import { useCallback, useMemo } from "react";
import { experimental_Icon as Icon, experimental_useSidebarThreads } from "@omnyo/plugin-sdk/app";
import { useProjectSidebarData } from "./project-data";

export type OtherCanvas = { projectId: string; name: string; unread: boolean };

export function useOtherCanvases(projectId: string, search: string, enabled = true) {
  const viewer = useCanvasViewer();
  const active = enabled && viewer?.userId === LOCAL_OWNER;
  const { projects } = experimental_useSidebarThreads();

  const eligible = useMemo(
    () => (active ? projects.filter((project) => project.id !== projectId) : []),
    [active, projects, projectId],
  );

  const { entry, retryProject } = useProjectSidebarData(eligible);

  const retry = useCallback(() => {
    for (const row of entry.value) if (row.error || row.unseenError) retryProject(row.projectId);
  }, [entry.value, retryProject]);

  const list = useMemo(() => {
    if (!active) return [];
    const query = search.toLowerCase();

    return projects.flatMap((project): OtherCanvas[] => {
      const row = entry.value?.find((item) => item.projectId === project.id);

      return row?.project?.sections.some((section) => section.archivedAt === null) &&
        project.name.toLowerCase().includes(query)
        ? [{ projectId: project.id, name: project.name, unread: row.unseen.length > 0 }]
        : [];
    });
  }, [entry.value, projects, search, active]);

  return {
    canvases: list,
    loading:
      active &&
      eligible.length > 0 &&
      (entry.value.length === 0 || entry.value.some((row) => row.pending)),
    error: active
      ? (entry.error ??
        entry.value?.find((row) => row.error || row.unseenError)?.error ??
        entry.value?.find((row) => row.unseenError)?.unseenError ??
        null)
      : null,
    retry,
  };
}

export function OtherCanvases({
  canvases: list,
  error,
  searching,
  loading = false,
  onOpen,
  onRetry,
}: {
  canvases: readonly OtherCanvas[];
  error: string | null;
  searching: boolean;
  loading?: boolean;
  onOpen(projectId: string): void;
  onRetry(): void;
}) {
  if (list.length === 0 && error === null && !loading) return null;

  return (
    <details
      key={searching ? "searching" : "browsing"}
      role="treeitem"
      tabIndex={-1}
      aria-label="Other canvases"
      aria-expanded={searching}
      open={searching}
      className="cnv-project-section-row"
      onToggle={(event) =>
        event.currentTarget.setAttribute("aria-expanded", String(event.currentTarget.open))
      }
    >
      <summary tabIndex={-1}>
        <Icon name="ChevronRight" className="cnv-project-row-caret" aria-hidden />
        <span className="cnv-project-row">
          <Icon name="GridView" className="cnv-project-icon" aria-hidden />
          <span className="flex-1 min-w-0 truncate">Other canvases</span>
          {list.length > 0 ? (
            <span className="flex-none px-1.5 rounded-full bg-muted text-muted-foreground text-2xs leading-[18px]">
              {list.length}
            </span>
          ) : null}
        </span>
      </summary>
      <div role="group">
        {loading ? <CanvasLoadingSkeleton label="other canvases" variant="list" /> : null}
        {error ? (
          <LoadError title="Couldn't load other canvases" message={error} onRetry={onRetry} />
        ) : null}
        {list.map((canvas) => (
          <ProjectBoardRow
            paneTitle={canvas.name}
            subPath={projectPath(canvas.projectId, { kind: "h" })}
            key={canvas.projectId}
            role="treeitem"
            tabIndex={-1}
            type="button"
            className="cnv-project-row"
            title={`Open the ${canvas.name} canvas`}
            onOpen={() => onOpen(canvas.projectId)}
          >
            <Icon name="GridView" className="cnv-project-icon" aria-hidden />
            <span className="flex-1 min-w-0 truncate">{canvas.name}</span>
            {canvas.unread ? (
              <span className="flex-none px-1.5 rounded-full bg-muted text-muted-foreground text-2xs leading-[18px]">
                New
              </span>
            ) : null}
          </ProjectBoardRow>
        ))}
      </div>
    </details>
  );
}
