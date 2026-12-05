import { useTasksQuery, useTasksRpc } from "../../shell/data";
import type { TaskStatus } from "../../shared/contract";
import type { WorkLedgerFilters } from "../../shared/work-contract";

const WORK_CHANNELS = [
  "tasks:changed",
  "threads:changed",
  "comments:changed",
  "projects:changed",
  "work:changed",
] as const;

export function useWorkItems(filters: WorkLedgerFilters) {
  return useTasksQuery(
    async (rpc) => rpc.call("listWorkItems", filters),
    WORK_CHANNELS,
    [filters],
  );
}

export function useWorkSummary(
  filters: Pick<WorkLedgerFilters, "who" | "appProjectId">,
) {
  return useTasksQuery(
    async (rpc) => rpc.call("workSummary", filters),
    WORK_CHANNELS,
    [filters],
  );
}

export function useWorkItem(taskKey: string | null) {
  return useTasksQuery(
    async (rpc) =>
      (await rpc.call("getWorkItem", { taskKey: taskKey ?? "" })).item,
    WORK_CHANNELS,
    [taskKey],
    { enabled: taskKey !== null },
  );
}

export function useWorkActions() {
  const rpc = useTasksRpc();

  return {
    setStatus: (taskId: string, status: TaskStatus) =>
      rpc.call("updateTask", { taskId, status }),
    setOwner: (taskId: string, ownerUserId: string | null) =>
      rpc.call("updateTask", { taskId, ownerUserId }),
    followEvidence: (taskId: string) =>
      rpc.call("setWorkStatusSource", { taskId, source: "derived" }),
    linkPullRequest: (taskId: string, url: string) =>
      rpc.call("linkPullRequest", { taskId, url }),
    unlinkPullRequest: (taskId: string, repo: string, number: number) =>
      rpc.call("unlinkPullRequest", { taskId, repo, number }),
    approveWorkRepository: (repo: string) =>
      rpc.call("approveWorkRepository", { repo }),
    refresh: (taskId: string | null) =>
      rpc.call("refreshWorkEvidence", { taskId }),
    setDeploySource: (
      projectId: string,
      source: { repo: string; environment: string } | null,
    ) => rpc.call("setDeploySource", { projectId, source }),
    checkDeploySource: (repo: string, environment: string) =>
      rpc.call("checkDeploySource", { repo, environment }),
    listDeployEnvironments: (repo: string) =>
      rpc.call("listDeployEnvironments", { repo }),
  };
}
