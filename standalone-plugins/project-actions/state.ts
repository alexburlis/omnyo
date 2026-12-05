import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { Config, Run, State } from "./contract";

export type Snapshot = Config & { runs: Run[]; states: State[] };

export type LoadProject = (projectId: string) => Promise<Snapshot>;

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

interface ProjectState {
  snapshot: Snapshot;
  loadError: string | null;
}

type RefreshPhase =
  | { kind: "idle" }
  | { kind: "loading"; pending: Promise<void> }
  | { kind: "loading_queued"; pending: Promise<void>; nextLoad: LoadProject };

interface Entry {
  value: ProjectState;
  listeners: Set<() => void>;
  phase: RefreshPhase;
}

const projects = new Map<string, Entry>();

function emptyEntry(): Entry {
  return {
    value: { snapshot: { revision: 0, actions: [], runs: [], states: [] }, loadError: null },
    listeners: new Set(),
    phase: { kind: "idle" },
  };
}

const noProject = emptyEntry();

function entryFor(projectId: string): Entry {
  let entry = projects.get(projectId);

  if (!entry) {
    entry = emptyEntry();
    projects.set(projectId, entry);
  }

  return entry;
}

function publish(entry: Entry, value: ProjectState) {
  entry.value = value;

  for (const listener of entry.listeners) listener();
}

async function refreshProject(projectId: string, load: LoadProject) {
  const entry = entryFor(projectId);

  switch (entry.phase.kind) {
    case "loading":
    case "loading_queued":
      entry.phase = { kind: "loading_queued", pending: entry.phase.pending, nextLoad: load };

      return entry.phase.pending;
    case "idle": {
      let resolvePending = () => {};

      const pending = new Promise<void>((resolve) => {
        resolvePending = resolve;
      });

      entry.phase = { kind: "loading", pending };

      void (async () => {
        let currentLoad: LoadProject | null = load;

        try {
          while (currentLoad) {
            try {
              const snapshot = await currentLoad(projectId);

              if (snapshot.revision >= entry.value.snapshot.revision) {
                publish(entry, { snapshot, loadError: null });
              }
            } catch (cause) {
              const reason = cause instanceof Error ? cause.message.trim() : "";

              const loadError = reason
                ? `Could not refresh project actions: ${reason}`
                : "Could not refresh project actions.";

              if (entry.value.loadError !== loadError) {
                publish(entry, { snapshot: entry.value.snapshot, loadError });
              }
            }

            switch (entry.phase.kind) {
              case "idle":
                currentLoad = null;
                break;
              case "loading":
                currentLoad = null;
                entry.phase = { kind: "idle" };
                break;
              case "loading_queued":
                currentLoad = entry.phase.nextLoad;
                entry.phase = { kind: "loading", pending };
                break;
              default:
                assertNever(entry.phase);
            }
          }
        } finally {
          if (entry.phase.kind !== "idle") {
            entry.phase = { kind: "idle" };
          }

          resolvePending();
        }
      })();

      return pending;
    }

    default:
      return assertNever(entry.phase);
  }
}

export function useProjectActions(projectId: string | null, load: LoadProject) {
  const entry = projectId === null ? noProject : entryFor(projectId);

  const subscribe = useCallback(
    (listener: () => void) => {
      entry.listeners.add(listener);

      return () => {
        entry.listeners.delete(listener);
      };
    },
    [entry],
  );

  const getSnapshot = useCallback(() => entry.value, [entry]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const refresh = useCallback(
    () => (projectId === null ? Promise.resolve() : refreshProject(projectId, load)),
    [projectId, load],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { ...state, refresh };
}
