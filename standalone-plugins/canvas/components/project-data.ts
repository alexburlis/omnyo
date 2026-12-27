import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import {
  useRealtime,
  useRpc,
  type ExperimentalProjectSidebarItemsRegistration,
} from "@omnyo/plugin-sdk/app";
import { realtimeChannel, type CanvasRpcContract } from "../contract";
import { projectRealtimeChannel, type ProjectCanvas } from "../project-contract";
import { readProjectCanvas } from "./shared-rpc";
import { ModelCache } from "./model-cache";
import { LOCAL_OWNER } from "../access-contract";
import { useCanvasViewerState } from "./access-data";

type SidebarData = {
  projectId: string;
  project: ProjectCanvas | null;
  unseen: readonly string[];
  error: string | null;
  unseenError: string | null;
  pending: boolean;
};

const projectSignal = z.object({ projectId: z.string() });

const boardSignal = z.object({ threadId: z.string() });

function readQueue() {
  let active = 0;
  const waiting: (() => void)[] = [];

  return <Value>(read: () => Promise<Value>): Promise<Value> =>
    new Promise((resolve, reject) => {
      const run = () => {
        active++;
        void Promise.resolve()
          .then(read)
          .then(resolve, reject)
          .finally(() => {
            active--;
            waiting.shift()?.();
          });
      };

      if (active < 8) run();
      else waiting.push(run);
    });
}

const readProject = readQueue();

const readUnseen = readQueue();

export function useProjectSidebarData(
  projects: Parameters<ExperimentalProjectSidebarItemsRegistration["useItems"]>[0]["projects"],
) {
  const rpc = useRpc<CanvasRpcContract>();
  const viewerState = useCanvasViewerState();
  const viewer = viewerState.value;

  const { projectsCache, unseenCache } = useMemo(
    () => ({
      projectsCache: new ModelCache<ProjectCanvas>("Canvas could not load. Retry.", "subscribed"),
      unseenCache: new ModelCache<readonly string[]>(
        "Canvas updates could not load. Retry.",
        "subscribed",
      ),
    }),
    [rpc, viewer, viewerState.epoch],
  );

  const key = JSON.stringify(
    viewer?.userId === LOCAL_OWNER ? projects.map((project) => project.id).sort() : [],
  );

  const ids = useMemo(() => z.array(z.string()).parse(JSON.parse(key)), [key]);

  const store = useMemo(() => {
    let previous: {
      projects: ReturnType<typeof projectsCache.read>[];
      unseen: ReturnType<typeof unseenCache.read>[];
      value: readonly SidebarData[];
    } | null = null;

    return {
      subscribe(listener: () => void) {
        const releases = ids.flatMap((id) => [
          projectsCache.subscribe(id, listener),
          unseenCache.subscribe(id, listener),
        ]);

        return () => {
          for (const release of releases) release();
        };
      },
      read() {
        const projectModels = ids.map((id) => projectsCache.read(id));
        const unseenModels = ids.map((id) => unseenCache.read(id));

        if (
          previous &&
          projectModels.every((model, index) => previous?.projects[index] === model) &&
          unseenModels.every((model, index) => previous?.unseen[index] === model)
        )
          return previous.value;

        const value = ids.map((projectId, index): SidebarData => {
          const project = projectModels[index];
          const unseen = unseenModels[index];

          return {
            projectId,
            project: project?.value ?? null,
            unseen: unseen?.value ?? [],
            error: project?.error ?? null,
            unseenError: unseen?.error ?? null,
            pending: project?.value == null && project?.error == null,
          };
        });

        previous = { projects: projectModels, unseen: unseenModels, value };

        return value;
      },
    };
  }, [ids, projectsCache, unseenCache]);

  const value = useSyncExternalStore(store.subscribe, store.read);

  const acceptProject = useCallback(
    (project: ProjectCanvas) => {
      if (!ids.includes(project.projectId)) return;
      const current = projectsCache.read(project.projectId).value;

      if (!current || current.revision < project.revision) {
        projectsCache.accept(project.projectId, project);
      }
    },
    [ids, projectsCache],
  );

  const refreshProject = useCallback(
    (projectId: string, force = true, failedOnly = false) => {
      if (!ids.includes(projectId)) return;
      const project = projectsCache.read(projectId);
      const unseen = unseenCache.read(projectId);

      if (!failedOnly || project.error || project.value === null)
        projectsCache.load(
          projectId,
          () => readProject(() => readProjectCanvas(rpc, projectId)),
          force,
        );

      if (!failedOnly || unseen.error || unseen.value === null)
        unseenCache.load(
          projectId,
          () =>
            readUnseen(
              async () =>
                (
                  await rpc.call(
                    "project.unseen",
                    { projectId },
                    {
                      pageLoad: true,
                      timeoutMs: 10_000,
                      retryOnConnectionError: true,
                      retryOnHeaderTimeout: true,
                      retryOnBodyTimeout: true,
                    },
                  )
                ).sectionIds,
            ),
          force,
        );
    },
    [rpc, ids, projectsCache, unseenCache],
  );

  const retryProject = useCallback(
    (projectId: string) => refreshProject(projectId, true, true),
    [refreshProject],
  );

  const refresh = useCallback(() => {
    for (const id of ids) refreshProject(id);
  }, [ids, refreshProject]);

  useEffect(() => {
    for (const id of ids) refreshProject(id, false);
  }, [ids, refreshProject]);
  useRealtime(projectRealtimeChannel, (payload) => {
    const event = projectSignal.safeParse(payload);

    if (event.success && ids.includes(event.data.projectId)) refreshProject(event.data.projectId);
  });
  useRealtime(realtimeChannel, (payload) => {
    const event = boardSignal.safeParse(payload);

    if (!event.success) return;

    for (const row of value)
      if (row.project?.sections.some((section) => section.id === event.data.threadId))
        refreshProject(row.projectId);
  });

  return { entry: { value, error: null }, acceptProject, refresh, refreshProject, retryProject };
}
