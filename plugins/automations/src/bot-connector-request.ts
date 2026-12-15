import type { Policy } from "./bot-event-contract.js";
import type { AccessRequest } from "./bot-access-contract.js";

export function githubIntakeRequest(
  p: Policy,
  revision: number,
): AccessRequest | null {
  const f = p.filter;

  if (
    p.level !== "investigate" ||
    p.audience !== "private" ||
    p.condition ||
    p.wait ||
    p.edit ||
    !p.allowance ||
    f.kind !== "github" ||
    p.allowance.hostId !== f.watch.hostId
  )
    return null;

  return {
    projectId: p.projectId,
    operationId: "github-intake-" + p.triggerId + "-" + revision,
    revision: 1,
    required: true,
    scope: {
      workspaceId: p.workspaceId,
      profileId: f.watch.profileId,
      assignmentId: p.assignmentId,
      generation: p.generation,
      assignmentRevision: p.assignmentRevision,
      audience: "private",
      hostId: f.watch.hostId,
      operation: "github.events.receive",
      resourceId: "github:" + f.repositoryId + ":" + f.repo + "#" + f.prNumber,
      accountId: f.watch.accountId,
      organizationId: f.watch.organizationId,
      purpose:
        "Receive failed checks for " +
        f.name +
        " on " +
        f.repo +
        " #" +
        f.prNumber,
      unattended: true,
      rule: { id: p.triggerId, revision },
    },
  };
}
