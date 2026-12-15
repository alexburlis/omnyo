import type { WorkPullRequestRecord, WorkReviewRequestRecord } from "../db";
import type { WorkPullRequest } from "../shared/work-contract";

export function presentWorkPullRequest(
  pr: WorkPullRequestRecord,
  approved: boolean,
  reviews: readonly WorkReviewRequestRecord[],
): WorkPullRequest {
  return {
    repo: pr.repo,
    number: pr.number,
    url: pr.url,
    access: approved ? "approved" : "not_approved",
    title: approved ? pr.title : null,
    state: approved ? (pr.state ?? "unknown") : "unknown",
    checks: {
      state: approved ? (pr.checksState ?? "unknown") : "unknown",
      failed: approved ? pr.checksFailed : null,
      total: approved ? pr.checksTotal : null,
    },
    headRef: approved ? pr.headRef : null,
    baseRef: approved ? pr.baseRef : null,
    mergedAt: approved ? pr.mergedAt : null,
    mergeCommitSha:
      approved && pr.state === "merged" ? pr.mergeCommitSha : null,
    reviewSummary:
      approved && pr.reviewSummary ? JSON.parse(pr.reviewSummary) : null,
    reviewDecision: approved ? pr.reviewDecision : null,
    fetchedAt: approved ? pr.fetchedAt : null,
    fetchError: approved ? pr.fetchError : null,
    reviewRequests: approved
      ? reviews.map(({ kind, login, requestedAt }) => ({
          kind,
          login,
          requestedAt,
        }))
      : [],
  };
}
