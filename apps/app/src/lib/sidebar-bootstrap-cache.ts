import {
  sidebarBootstrapResponseSchema,
  type SidebarBootstrapResponse,
} from "@omnyo/server-contract";
import { rawStringLocalStorage, withLocalStorage } from "@/lib/browser-storage";
import { createLastKnownCache } from "@/lib/last-known-cache";

const SIDEBAR_BOOTSTRAP_CACHE_PREFIX = "omnyo.sidebar-bootstrap";

const SIDEBAR_BOOTSTRAP_CACHE_VERSION = "1";

const SIDEBAR_BOOTSTRAP_OBSOLETE_PREFIX = "bb.sidebar-bootstrap";

const sidebarBootstrapCache = createLastKnownCache({
  prefix: SIDEBAR_BOOTSTRAP_CACHE_PREFIX,
  obsoletePrefixes: [SIDEBAR_BOOTSTRAP_OBSOLETE_PREFIX],
  version: SIDEBAR_BOOTSTRAP_CACHE_VERSION,
  schema: sidebarBootstrapResponseSchema,
});

export const SIDEBAR_BOOTSTRAP_CACHE_KEY = sidebarBootstrapCache.key();

export const MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT = 30;

const SIDEBAR_BOOTSTRAP_WRITE_IDLE_TIMEOUT_MS = 5_000;

const SIDEBAR_BOOTSTRAP_WRITE_FALLBACK_DELAY_MS = 1_000;

type SidebarProject = SidebarBootstrapResponse["projects"][number];

function boundProject(project: SidebarProject): SidebarProject {
  return project.threads.length <= MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT
    ? project
    : {
        ...project,
        threads: project.threads.slice(
          0,
          MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT,
        ),
      };
}

function boundSidebarBootstrapForCache(
  response: SidebarBootstrapResponse,
): SidebarBootstrapResponse {
  const projectIds = new Set([
    ...response.projects.map((project) => project.id),
    response.personalProject.id,
  ]);

  return {
    sections: response.sections,
    groups: response.groups,
    orderedProjectIds: response.orderedProjectIds.filter((id) =>
      projectIds.has(id),
    ),
    projects: response.projects.map(boundProject),
    personalProject: boundProject(response.personalProject),
  };
}

let replay: SidebarBootstrapResponse | null | undefined;

export function readCachedSidebarBootstrap(): SidebarBootstrapResponse | null {
  if (replay === undefined) {
    const cached = sidebarBootstrapCache.read(SIDEBAR_BOOTSTRAP_CACHE_KEY);

    const withoutWork = (project: SidebarProject): SidebarProject => ({
      ...project,
      threads: project.threads.map((thread) => ({ ...thread, work: null })),
    });

    replay =
      cached === null
        ? null
        : {
            ...cached,
            projects: cached.projects.map(withoutWork),
            personalProject: withoutWork(cached.personalProject),
          };
  }

  return replay;
}

let pendingWrite: SidebarBootstrapResponse | null = null;

let lastWrittenSerialized: string | null = null;

let staleVersionsPruned = false;

let pruneIdleHandle: number | null = null;

let pruneTimerHandle: ReturnType<typeof setTimeout> | null = null;

function cancelScheduledPrune(): void {
  if (pruneIdleHandle !== null && typeof window !== "undefined") {
    window.cancelIdleCallback?.(pruneIdleHandle);
    pruneIdleHandle = null;
  }

  if (pruneTimerHandle !== null) {
    clearTimeout(pruneTimerHandle);
    pruneTimerHandle = null;
  }
}

function pruneStaleSidebarBootstrapKeys(): void {
  pruneIdleHandle = null;
  pruneTimerHandle = null;

  if (staleVersionsPruned) return;
  staleVersionsPruned = true;

  const versionPrefix = `${SIDEBAR_BOOTSTRAP_CACHE_KEY}.`;

  withLocalStorage((storage) => {
    const stale: string[] = [];

    for (let index = 0; index < storage.length; index += 1) {
      const stored = storage.key(index);

      if (
        stored !== null &&
        ((stored.startsWith(`${SIDEBAR_BOOTSTRAP_CACHE_PREFIX}.`) &&
          stored !== SIDEBAR_BOOTSTRAP_CACHE_KEY &&
          !stored.startsWith(versionPrefix)) ||
          stored === SIDEBAR_BOOTSTRAP_OBSOLETE_PREFIX ||
          stored.startsWith(`${SIDEBAR_BOOTSTRAP_OBSOLETE_PREFIX}.`))
      ) {
        stale.push(stored);
      }
    }

    for (const key of stale) storage.removeItem(key);
  }, undefined);
}

function schedulePrune(): void {
  if (
    staleVersionsPruned ||
    pruneIdleHandle !== null ||
    pruneTimerHandle !== null
  )
    return;

  if (
    typeof window !== "undefined" &&
    typeof window.requestIdleCallback === "function"
  ) {
    pruneIdleHandle = window.requestIdleCallback(
      pruneStaleSidebarBootstrapKeys,
      {
        timeout: 1500,
      },
    );

    return;
  }

  pruneTimerHandle = setTimeout(pruneStaleSidebarBootstrapKeys, 0);
}

function flushPendingWrite(): void {
  const value = pendingWrite;
  pendingWrite = null;

  if (value === null) return;

  let serialized: string;

  try {
    serialized = JSON.stringify(value);
  } catch {
    sidebarBootstrapCache.write(SIDEBAR_BOOTSTRAP_CACHE_KEY, value);

    return;
  }

  if (serialized === lastWrittenSerialized) return;
  lastWrittenSerialized = serialized;
  rawStringLocalStorage.setItem(SIDEBAR_BOOTSTRAP_CACHE_KEY, serialized);
  schedulePrune();
}

export function writeCachedSidebarBootstrap(
  response: SidebarBootstrapResponse,
): void {
  let bounded: SidebarBootstrapResponse;

  try {
    bounded = boundSidebarBootstrapForCache(response);
  } catch {
    return;
  }

  replay = bounded;
  const alreadyScheduled = pendingWrite !== null;
  pendingWrite = bounded;

  if (alreadyScheduled || typeof window === "undefined") return;

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(flushPendingWrite, {
      timeout: SIDEBAR_BOOTSTRAP_WRITE_IDLE_TIMEOUT_MS,
    });

    return;
  }

  window.setTimeout(
    flushPendingWrite,
    SIDEBAR_BOOTSTRAP_WRITE_FALLBACK_DELAY_MS,
  );
}

export function clearCachedSidebarBootstrap(): void {
  replay = null;
  pendingWrite = null;
  lastWrittenSerialized = null;
  staleVersionsPruned = false;
  cancelScheduledPrune();
  sidebarBootstrapCache.clear();
}

export function resetSidebarBootstrapCacheForTest(): void {
  replay = undefined;
  pendingWrite = null;
  lastWrittenSerialized = null;
  staleVersionsPruned = false;
  cancelScheduledPrune();
}
