import type { createPrWatches } from "./bot-watch.js";
import type { FollowObservation, FollowOwner } from "./review-follow-up.js";

type WatchReader = Pick<ReturnType<typeof createPrWatches>, "reviewEvidence" | "verifyWatch">;

export type ReviewAuthority = Pick<FollowOwner, "submit" | "receipt"> & {
  current(
    principalId: string,
    repo: string,
    number: number,
    workspaceId: string,
  ): readonly (FollowObservation & {
    projectId: string;
    assignmentRevision: number;
  })[];
};

// INVARIANT: Reading comments and submitting a continuation require the separate review owner.
export function bindReviewWatch(owner: ReviewAuthority, watches: WatchReader): FollowOwner {
  return {
    current(principal, repo, number, workspaceId) {
      return owner.current(principal, repo, number, workspaceId).flatMap((snapshot) => {
        const watch = watches.reviewEvidence(principal, snapshot.watchId);

        if (
          !watch ||
          snapshot.principalId !== principal ||
          snapshot.workspaceId !== workspaceId ||
          watch.scope.workspaceId !== workspaceId ||
          watch.scope.projectId !== snapshot.projectId ||
          watch.scope.assignmentId !== snapshot.assignmentId ||
          watch.scope.assignmentRevision !== snapshot.assignmentRevision ||
          watch.scope.generation !== snapshot.generation ||
          watch.target.repositoryId !== snapshot.repositoryId ||
          watch.target.repo.toLowerCase() !== snapshot.repo.toLowerCase() ||
          watch.target.number !== snapshot.number ||
          watch.node !== snapshot.prNodeId ||
          watch.head !== snapshot.head ||
          watch.epoch !== snapshot.watchEpoch ||
          watch.state !== snapshot.state
        )
          return [];

        const failures = watch.attempts.map(({ check, observedAt }) => ({
          kind: "ci" as const,
          id: check.stream,
          revision: check.revision,
          summary: `${check.name} · Attempt ${check.attempt} · ${check.conclusion}`,
          url: check.url,
          at: observedAt,
        }));

        return [
          {
            ...snapshot,
            complete:
              snapshot.complete && watch.complete && (watch.state !== "open" || watch.ready),
            failures: [
              ...snapshot.failures.filter((event) => event.kind === "conflict"),
              ...failures,
            ],
          },
        ];
      });
    },
    async refreshChecks({ principalId, watchId, head, watchEpoch }) {
      await watches.verifyWatch(principalId, watchId, head, watchEpoch);
    },
    submit: (intent, context) => owner.submit(intent, context),
    receipt: (operationId, context) => owner.receipt(operationId, context),
  };
}
