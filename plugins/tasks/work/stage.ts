import type { Task, TaskStatus } from "../db/types";

export const WORK_STAGES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "merged",
  "live",
] as const;

export type WorkStage = (typeof WORK_STAGES)[number];

export type EvidenceStage = Exclude<WorkStage, "backlog" | "todo" | "done">;

export interface StageEvidence {
  pullRequests: Array<{
    state: "open" | "draft" | "merged" | "closed" | null;
    live: boolean;
  }>;
  runningChat: boolean;
  branch: boolean;
}

export function deriveEvidenceStage(
  evidence: StageEvidence,
): EvidenceStage | null {
  const prs = evidence.pullRequests.filter(
    (pr) => pr.state !== null && pr.state !== "closed",
  );

  if (prs.length > 0 && prs.every((pr) => pr.state === "merged")) {
    return prs.every((pr) => pr.live) ? "live" : "merged";
  }

  if (prs.some((pr) => pr.state === "open")) return "in_review";

  if (prs.some((pr) => pr.state === "draft")) return "in_progress";

  if (evidence.runningChat || evidence.branch) return "in_progress";

  return null;
}

export function statusForEvidenceStage(
  stage: EvidenceStage,
): Extract<TaskStatus, "in_progress" | "in_review" | "done"> {
  switch (stage) {
    case "in_progress":
      return "in_progress";
    case "in_review":
      return "in_review";
    case "merged":
    case "live":
      return "done";
  }
}

export function workStage(
  task: Pick<Task, "status" | "statusSource">,
  evidence: StageEvidence,
): WorkStage | null {
  if (task.status === "canceled") return null;
  const derived = deriveEvidenceStage(evidence);

  if (task.statusSource === "derived" && derived !== null) return derived;

  if (task.status === "done" && (derived === "merged" || derived === "live"))
    return derived;

  return task.status;
}
