import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasLoadingSkeleton } from "./loading-skeleton";
import { CanvasLoadStatus } from "./load-status";
import { CanvasCacheBoundary } from "./canvas-cache";
import { LOCAL_OWNER } from "../access-contract";
import { CanvasSidebarView, useCanvasGroups } from "./canvas-sidebar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  experimental_useSidebarThreads,
  experimental_useViewStateSlot,
} from "@omnyo/plugin-sdk/app";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import type { Board } from "../contract";
import type { Rect, Viewport } from "../lib/layout";
import { bufferedWorldWindow } from "../lib/spatial";
import { nextSemanticDetail } from "../lib/semantic";
import { rememberedHeights } from "../lib/measured-heights";
import type { SourceState } from "../source-contract";
import { NO_CULL_NODE_THRESHOLD } from "./board-layer";
import {
  fitOverviewSurface,
  intersects,
  projectFit,
  projectSurfaceOptions,
  worldWindow,
} from "./project-geometry";
import { ProjectSectionLayer, type ProjectLayerModel } from "./project-section";
import { useProjectSidebarData } from "./project-data";
import { useOverviewBoards } from "./overview-boards";
import { WorldSurface, type BoardCommands } from "./world";
import { isOverviewCamera, overviewViewSlot } from "./project-view-state";
import {
  layoutOverview,
  rectStyle,
  translate,
  overviewSectionHeaderHeight,
  type OverviewGeometry,
} from "./overview-layout";

const workspace = { hostId: null, environmentId: null };

const idle = () => {};

const noSources: readonly SourceState[] = [];

const detailZoom = 0.35;

const contentZoom = 0.1;

const sectionKeys = z.array(z.string());

export function CanvasOverview() {
  const state = useCanvasGroups();

  if (!state.viewer && !state.error)
    return <CanvasLoadingSkeleton label="canvases" variant="overview" />;

  if (state.viewer?.userId === LOCAL_OWNER)
    return (
      <CanvasCacheBoundary key={JSON.stringify(state.viewer)}>
        <OwnerCanvasOverview />
      </CanvasCacheBoundary>
    );

  return (
    <CanvasSidebarView
      groups={state.groups}
      teamName={state.teamName}
      activeProjectId={null}
      error={state.error}
      loading={state.loading}
      onRetry={state.reload}
      onOpen={state.open}
      density="page"
    />
  );
}

function OwnerCanvasOverview() {
  const navigate = experimental_useAppNavigate();

  const { projects, threads, status } = experimental_useSidebarThreads({
    experimental_lifecycles: ["active", "shelved"],
  });

  const { entry, refresh, retryProject } = useProjectSidebarData(projects);

  const sectionKey = JSON.stringify(
    entry.value
      ?.flatMap(({ project }) =>
        project?.archivedAt === null
          ? project.sections.filter((section) => section.archivedAt === null).map(({ id }) => id)
          : [],
      )
      .toSorted() ?? [],
  );

  const sectionIds = useMemo(() => sectionKeys.parse(JSON.parse(sectionKey)), [sectionKey]);
  const { boards, load } = useOverviewBoards(sectionIds);

  const [geometries, setGeometries] = useState<ReadonlyMap<string, OverviewGeometry>>(new Map());

  const [selected, setSelected] = useState<{ sectionId: string; nodeId: string } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hasOpened, setHasOpened] = useState(false);
  const commands = useRef<BoardCommands | null>(null);

  const setCommands = useCallback((next: BoardCommands) => {
    commands.current = next;
  }, []);

  const viewSlot = experimental_useViewStateSlot(overviewViewSlot, isOverviewCamera);
  const [openedCamera] = useState(() => viewSlot.read());
  const cameraRef = useRef<Viewport | null>(openedCamera);

  useEffect(
    () => () => {
      const camera = cameraRef.current;

      if (camera) viewSlot.write({ x: camera.x, y: camera.y, zoom: camera.zoom });
    },
    [viewSlot],
  );

  const updateSize = useCallback((viewport: Viewport, next: typeof size) => {
    cameraRef.current = viewport;
    setSize((current) =>
      current.width === next.width && current.height === next.height ? current : next,
    );
  }, []);

  const reportLayout = useCallback(
    (sectionId: string, layer: ProjectLayerModel) => {
      const row = boards.get(sectionId);

      if (row?.kind !== "ready") return;
      setGeometries((current) => {
        const previous = current.get(sectionId);

        return previous?.board === row.board && previous.layout === layer.localLayout
          ? current
          : new Map(current).set(sectionId, { board: row.board, layout: layer.localLayout });
      });
    },
    [boards],
  );

  const { groups, layout } = useMemo(() => {
    const heights = new Map(
      [...boards.values()].flatMap((row) =>
        row.kind === "ready"
          ? [
              [
                row.board.threadId,
                new Map(
                  [...rememberedHeights(row.board.threadId)].map(([id, entry]) => [
                    id,
                    entry.height,
                  ]),
                ),
              ] as const,
            ]
          : [],
      ),
    );

    return layoutOverview({
      projects,
      threads,
      canvases: entry.value,
      boards,
      geometries,
      heights,
    });
  }, [boards, geometries, entry.value, projects, threads]);

  const selectNode = useCallback((sectionId: string, node: Board["nodes"][number]) => {
    setSelected({ sectionId, nodeId: node.id });
  }, []);

  function zoomTo(rect: Rect, detail: Rect = rect) {
    const viewport = projectFit(rect, size, true);

    if (viewport.zoom >= detailZoom) {
      commands.current?.restore(viewport);

      return;
    }

    const zoom = Math.max(detailZoom, Math.min(1, (size.width - 96) / detail.width));
    const visibleWidth = Math.min(detail.width, (size.width - 96) / zoom);
    commands.current?.restore({
      zoom,
      x: size.width / 2 - (detail.x + visibleWidth / 2) * zoom,
      y: 48 - detail.y * zoom,
    });
  }

  function render(viewport: Viewport) {
    const visible = worldWindow(viewport, size);
    const viewportWindow = bufferedWorldWindow(viewport, size, 1.5, 2400);
    const detail = nextSemanticDetail("evidence", viewport.zoom);
    const overview = viewport.zoom < detailZoom;
    const showContent = viewport.zoom >= contentZoom;

    let totalNodes = 0;

    for (const row of boards.values()) {
      if (row.kind === "ready") totalNodes += row.board.nodes.length;
    }

    const cullWindow =
      totalNodes <= NO_CULL_NODE_THRESHOLD ? null : bufferedWorldWindow(viewport, size, 3.0, 3600);

    return groups.map(({ id, name, sections, chats, views, bounds, offset }) => {
      const first = sections[0];

      const projectViewportWindow =
        viewportWindow === null ? null : translate(viewportWindow, -offset.x, -offset.y);

      const projectCullWindow =
        cullWindow === null ? null : translate(cullWindow, -offset.x, -offset.y);

      return (
        <div
          key={id}
          className="cnv-overview-project"
          data-canvas-project={id}
          data-overview={overview}
          style={{ left: offset.x, top: offset.y }}
        >
          <ResourceContextMenu
            label={name}
            items={[
              {
                label: `Zoom to ${name}`,
                icon: "Maximize2",
                onSelect: () => zoomTo(bounds, first && translate(first.rect, offset.x, offset.y)),
              },
              {
                label: "Copy project name",
                icon: "Copy",
                onSelect: () => void experimental_copyToClipboard({ text: name }),
              },
            ]}
          >
            <button
              type="button"
              className="cnv-overview-group"
              aria-label={`Zoom to ${name} canvas`}
              style={rectStyle(translate(bounds, -offset.x, -offset.y))}
              onClick={() => zoomTo(bounds, first && translate(first.rect, offset.x, offset.y))}
            >
              <span className="cnv-overview-group-title">{name}</span>
            </button>
          </ResourceContextMenu>
          {sections.map(({ section, board, rect, layout }) => {
            const worldRect = translate(rect, offset.x, offset.y);

            return (
              <div key={section.id} data-project-section-id={section.id}>
                <ResourceContextMenu
                  label={section.title}
                  items={[
                    {
                      label: "Zoom to section",
                      icon: "Maximize2",
                      onSelect: () => zoomTo(worldRect),
                    },
                    {
                      label: "Copy section title",
                      icon: "Copy",
                      onSelect: () => void experimental_copyToClipboard({ text: section.title }),
                    },
                  ]}
                >
                  <section
                    className="cnv-project-section cnv-overview-section"
                    style={rectStyle({
                      x: rect.x - 16,
                      y: rect.y - overviewSectionHeaderHeight,
                      width: rect.width + 32,
                      height: rect.height + overviewSectionHeaderHeight + 16,
                    })}
                    aria-label={section.title}
                  >
                    <button
                      type="button"
                      className="cnv-overview-section-title"
                      onClick={() => zoomTo(worldRect)}
                    >
                      {section.title}
                    </button>
                  </section>
                </ResourceContextMenu>
                {!board || boards.get(section.id)?.error ? (
                  <div
                    style={rectStyle(board ? { ...rect, height: 120 } : rect)}
                    className="cnv-section-load-status absolute"
                  >
                    <CanvasLoadStatus
                      label={section.title}
                      error={boards.get(section.id)?.error}
                      onRetry={() => void load(section.id)}
                    />
                  </div>
                ) : null}
                {showContent && board ? (
                  <div inert={overview}>
                    <ProjectSectionLayer
                      section={section}
                      board={board}
                      inView={viewport.zoom >= 0.45 && intersects(worldRect, visible)}
                      zoom={viewport.zoom}
                      detail={detail}
                      viewportWindow={projectViewportWindow}
                      cullWindow={projectCullWindow}
                      showContentAtAnyZoom
                      selected={selected?.sectionId === section.id ? selected.nodeId : null}
                      workspace={workspace}
                      sources={noSources}
                      worldOffset={offset}
                      onSelect={selectNode}
                      onSelectIsland={idle}
                      onGeometry={reportLayout}
                      onSources={idle}
                    />
                  </div>
                ) : board && layout ? (
                  board.nodes.map((node) => {
                    const nodeRect = layout.nodes.get(node.id);

                    return nodeRect ? (
                      <span
                        key={node.id}
                        className="cnv-overview-module"
                        aria-hidden
                        style={rectStyle(translate(nodeRect, section.x, section.y))}
                      >
                        <span>{node.title ?? node.kind}</span>
                      </span>
                    ) : null;
                  })
                ) : null}
              </div>
            );
          })}
          {chats.map(({ id, label, rect }) => (
            <ResourceContextMenu
              key={id}
              label={label}
              items={[
                {
                  label: "Open chat",
                  icon: "ArrowUpRight",
                  onSelect: () => navigate.toThread(id),
                },
                {
                  label: "Copy chat title",
                  icon: "Copy",
                  onSelect: () => void experimental_copyToClipboard({ text: label }),
                },
              ]}
            >
              <button
                type="button"
                className="cnv-overview-item"
                style={rectStyle(rect)}
                onClick={() => navigate.toThread(id)}
              >
                <Icon name="MessageCircle" className="cnv-project-icon" aria-hidden />
                <span>{label}</span>
              </button>
            </ResourceContextMenu>
          ))}
          {views.map(({ id, title, rect }) => (
            <ResourceContextMenu
              key={id}
              label={title}
              items={[
                {
                  label: "Zoom to view",
                  icon: "Maximize2",
                  onSelect: () => zoomTo(translate(rect, offset.x, offset.y)),
                },
                {
                  label: "Copy view title",
                  icon: "Copy",
                  onSelect: () => void experimental_copyToClipboard({ text: title }),
                },
              ]}
            >
              <button
                type="button"
                className="cnv-overview-item"
                style={rectStyle(rect)}
                onClick={() => zoomTo(translate(rect, offset.x, offset.y))}
              >
                <Icon name="Pin" className="cnv-project-icon" aria-hidden />
                <span>{title}</span>
              </button>
            </ResourceContextMenu>
          ))}
        </div>
      );
    });
  }

  const projectError = entry.error;

  const error = status === "error" ? "Projects could not load." : projectError;

  const loading =
    status !== "ready" ||
    entry.value === null ||
    entry.value.some((row) => row.pending) ||
    sectionIds.some((id) => !boards.has(id));

  const showScene = groups.length > 0;
  const hasProjectErrors = entry.value.some((row) => row.error || row.unseenError);

  useEffect(() => {
    if (showScene && !hasOpened) setHasOpened(true);
  }, [showScene, hasOpened]);

  return (
    <div className="cnv-panel cnv-project" role="region" aria-label="Canvas overview">
      {hasOpened || showScene ? (
        <div className="cnv-project-world">
          <WorldSurface
            layout={layout}
            {...projectSurfaceOptions}
            fitBounds={fitOverviewSurface}
            {...(openedCamera ? { initialViewport: openedCamera } : {})}
            fitOnMount={openedCamera === null}
            liveZoomCssVar
            onViewportChange={updateSize}
            render={render}
            onSelect={() => setSelected(null)}
            onCommands={setCommands}
          />
        </div>
      ) : null}
      <div className="cnv-project-load-cards">
        {entry.value
          ?.filter((row) => (showScene && row.pending) || row.error || row.unseenError)
          .map((row) => (
            <div
              key={row.projectId}
              className="cnv-project-load-status"
              data-loading={!(row.error || row.unseenError) || undefined}
            >
              <CanvasLoadStatus
                compact
                label={
                  projects.find((project) => project.id === row.projectId)?.name ?? row.projectId
                }
                error={row.error ?? row.unseenError}
                onRetry={() => retryProject(row.projectId)}
              />
            </div>
          ))}
        {error ? (
          <LoadError
            title="Couldn't load canvases"
            message={error}
            onRetry={status === "error" ? undefined : refresh}
            className="cnv-load-card pointer-events-auto"
          />
        ) : null}
      </div>
      {!error && loading && !showScene ? (
        <CanvasLoadingSkeleton label="canvases" variant="overview" />
      ) : !error && groups.length === 0 && !hasProjectErrors ? (
        <div className="cnv-notice">No project canvases yet.</div>
      ) : null}
    </div>
  );
}
