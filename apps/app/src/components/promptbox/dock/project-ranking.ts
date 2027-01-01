import type { ThreadListEntry } from "@omnyo/domain";

export const LAUNCHER_PROJECT_CELLS = 7;

export function adjacentProject(
  ranked: readonly string[],
  current: string | null,
  step: -1 | 1,
): string | undefined {
  const index = current === null ? -1 : ranked.indexOf(current);

  if (index < 0) return step === 1 ? ranked[0] : ranked.at(-1);

  return ranked[(index + step + ranked.length) % ranked.length];
}

export const LAUNCHER_RANKING_WINDOW_MS = 14 * 86_400_000;

export interface RankableProject {
  id: string;
  threads: readonly Pick<
    ThreadListEntry,
    "parentThreadId" | "lastMessageAt" | "createdAt"
  >[];
}

interface ProjectRank {
  id: string;
  sidebarIndex: number;
  recentChats: number;
  latestActivity: number;
}

function rankProject(
  project: RankableProject,
  sidebarIndex: number,
  windowStart: number,
): ProjectRank {
  const recentActivity = project.threads
    .filter((thread) => thread.parentThreadId === null)
    .map((thread) => thread.lastMessageAt ?? thread.createdAt)
    .filter((activity) => activity >= windowStart);

  return {
    id: project.id,
    sidebarIndex,
    recentChats: recentActivity.length,
    latestActivity: recentActivity.reduce(
      (latest, activity) => Math.max(latest, activity),
      0,
    ),
  };
}

export function rankLauncherProjects(
  projects: readonly RankableProject[],
  now: number,
): readonly string[] {
  const windowStart = now - LAUNCHER_RANKING_WINDOW_MS;

  return projects
    .map((project, index) => rankProject(project, index, windowStart))
    .sort(
      (left, right) =>
        right.recentChats - left.recentChats ||
        right.latestActivity - left.latestActivity ||
        left.sidebarIndex - right.sidebarIndex,
    )
    .map((rank) => rank.id);
}

export function visibleProjectIds(
  ranked: readonly string[],
  selected: string | null,
): readonly string[] {
  const visible = ranked.slice(0, LAUNCHER_PROJECT_CELLS);

  if (selected === null || visible.includes(selected)) return visible;

  return [selected, ...ranked.slice(0, LAUNCHER_PROJECT_CELLS - 1)];
}
