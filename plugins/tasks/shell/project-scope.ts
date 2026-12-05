import type { Project, Task } from "../shared/contract.js";

export function projectsInAppScope(
  projects: readonly Project[],
  appProjectId: string | null,
): Project[] {
  return appProjectId === null
    ? [...projects]
    : projects.filter((project) => project.linkedAppProjectId === appProjectId);
}

export function tasksInAppScope(
  tasks: readonly Task[],
  projects: readonly Project[],
  appProjectId: string | null,
): Task[] {
  if (appProjectId === null) return [...tasks];

  const allowed = new Set(
    projectsInAppScope(projects, appProjectId).map((project) => project.id),
  );

  return tasks.filter((task) => allowed.has(task.projectId));
}
