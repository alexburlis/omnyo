import { parseUiPreferenceValue } from "@omnyo/domain";
import { z } from "zod";
import {
  sidebarBootstrapResponseSchema,
  type SidebarBootstrapResponse,
} from "@omnyo/server-contract";
import { getThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
import { createLastKnownCache } from "@/lib/last-known-cache";

const envelope = z.object({
  scope: z.string(),
  savedAt: z.number(),
  data: sidebarBootstrapResponseSchema,
  threadListProvider: z.string().optional(),
});

const cache = createLastKnownCache({
  prefix: "omnyo.sidebar-bootstrap",
  obsoletePrefixes: ["bb.sidebar-bootstrap"],
  version: "2",
  schema: envelope,
  maxEntries: 1,
});

export const SIDEBAR_BOOTSTRAP_CACHE_KEY = cache.key();

export const MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT = 200;

const MAX_TOTAL_THREADS = 200;

const MAX_BYTES = 1024 * 1024;

type Envelope = z.infer<typeof envelope>;

let replay: Envelope | null = null;

let pending: Envelope | null = null;

function flush() {
  const value = pending;
  pending = null;

  if (value && value.scope === getThreadOpenReadAuthority()?.key)
    cache.write(SIDEBAR_BOOTSTRAP_CACHE_KEY, value);
}

const MAX_AGE_MS = 24 * 60 * 60_000;

export function readCachedSidebarBootstrap(): SidebarBootstrapResponse | null {
  const authority = getThreadOpenReadAuthority();

  if (!authority) return null;
  const value = replay ?? cache.read(SIDEBAR_BOOTSTRAP_CACHE_KEY);

  if (
    !value ||
    value.scope !== authority.key ||
    !authority.projectIds.has(value.data.personalProject.id) ||
    Date.now() - value.savedAt > MAX_AGE_MS
  )
    return null;

  const allowedThreads = [...value.data.projects, value.data.personalProject]
    .flatMap((project) => project.threads)
    .filter((thread) => authority.threadIds.has(thread.id));

  const sectionIds = new Set(allowedThreads.map((thread) => thread.sectionId));

  return {
    ...value.data,
    sections: value.data.sections.filter((section) =>
      sectionIds.has(section.id),
    ),
    groups: value.data.groups.filter((group) =>
      authority.projectIds.has(group.projectId),
    ),
    projects: value.data.projects
      .filter((project) => authority.projectIds.has(project.id))
      .map((project) => ({
        ...project,
        threads: project.threads
          .filter((thread) => authority.threadIds.has(thread.id))
          .map((thread) => ({ ...thread, work: null })),
      })),
    personalProject: {
      ...value.data.personalProject,
      threads: value.data.personalProject.threads
        .filter((thread) => authority.threadIds.has(thread.id))
        .map((thread) => ({ ...thread, work: null })),
    },
  };
}

export function writeCachedSidebarBootstrap(
  response: SidebarBootstrapResponse,
): void {
  const authority = getThreadOpenReadAuthority();

  if (!authority || authority.source === "grant") return;
  let remaining = MAX_TOTAL_THREADS;

  const bound = (project: SidebarBootstrapResponse["personalProject"]) => {
    const threads = project.threads
      .filter(
        (thread) =>
          authority.threadIds.has(thread.id) &&
          thread.projectId === project.id &&
          thread.visibility === "visible" &&
          thread.deletedAt === null &&
          thread.archivedAt === null,
      )
      .slice(0, Math.min(MAX_CACHED_SIDEBAR_THREADS_PER_PROJECT, remaining));

    remaining -= threads.length;

    return { ...project, threads };
  };

  const projectIds = new Set([
    ...response.projects.map((project) => project.id),
    response.personalProject.id,
  ]);

  const value = {
    scope: authority.key,
    threadListProvider:
      replay?.scope === authority.key ? replay.threadListProvider : undefined,
    savedAt: Date.now(),
    data: {
      ...response,
      groups: response.groups.filter((group) =>
        authority.projectIds.has(group.projectId),
      ),
      orderedProjectIds: response.orderedProjectIds.filter((id) =>
        projectIds.has(id),
      ),
      projects: response.projects
        .filter((project) => authority.projectIds.has(project.id))
        .map(bound),
      personalProject: bound(response.personalProject),
    },
  };

  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_BYTES)
    return;
  replay = value;
  const scheduled = pending !== null;
  pending = value;

  if (!scheduled) {
    if (typeof requestIdleCallback === "function")
      requestIdleCallback(flush, { timeout: 5000 });
    else setTimeout(flush, 1000);
  }
}

export function clearCachedSidebarBootstrap(): void {
  replay = null;
  pending = null;
  cache.clear();
}

export function resetSidebarBootstrapCacheForTest(): void {
  replay = null;
  pending = null;
}

export function readCachedThreadListProvider(): string | null {
  if (readCachedSidebarBootstrap() === null) return null;
  const value = replay ?? cache.read(SIDEBAR_BOOTSTRAP_CACHE_KEY);

  return value?.threadListProvider ?? null;
}

export function rememberCachedThreadListProvider(value: unknown): void {
  const authority = getThreadOpenReadAuthority();
  const parsed = parseUiPreferenceValue("sidebar.threadListProvider", value);
  const stored = replay ?? cache.read(SIDEBAR_BOOTSTRAP_CACHE_KEY);

  if (
    authority?.source !== "live" ||
    !parsed.success ||
    stored?.scope !== authority.key
  )
    return;
  replay = { ...stored, threadListProvider: parsed.value };
  pending = replay;
  flush();
}
