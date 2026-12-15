import { z } from "zod";
import type { FollowObservation } from "./review-follow-up.js";

const oid = z.string().regex(/^[a-f0-9]{40}$/);

const instant = z.iso.datetime({ offset: true });

const page = z.object({ hasNextPage: z.boolean() });

const pull = z.object({
  id: z.string().min(1),
  number: z.int().positive(),
  headRefOid: oid,
  baseRefOid: oid,
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  updatedAt: instant,
  state: z.enum(["OPEN", "MERGED", "CLOSED"]),
  isDraft: z.boolean(),
  reviewDecision: z.string().nullable(),
  mergedAt: instant.nullable(),
  mergeCommit: z.object({ oid }).nullable(),
  reviewThreads: z.object({
    pageInfo: page,
    nodes: z.array(
      z.object({
        id: z.string().min(1),
        isResolved: z.boolean(),
        isOutdated: z.boolean(),
        comments: z.object({
          pageInfo: page,
          nodes: z.array(
            z.object({
              id: z.string().min(1),
              author: z.object({ login: z.string() }).nullable(),
              url: z.url(),
              updatedAt: instant,
              bodyText: z.string(),
              state: z.string(),
            }),
          ),
        }),
      }),
    ),
  }),
});

const result = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({
    repository: z.object({
      databaseId: z.int().positive(),
      nameWithOwner: z.string(),
      pullRequest: pull,
    }),
  }),
});

type Target = Pick<FollowObservation, "repo" | "repositoryId" | "number" | "prNodeId" | "head">;

type Review = Pick<
  FollowObservation,
  "state" | "review" | "merge" | "threads" | "complete" | "failures"
>;

// The watch owner supplies a read bound to the reviewed account and repository.
// A check-only grant is insufficient to obtain review comment text.
export async function readPrivateReview(
  target: Target,
  read: (args: string[], signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
): Promise<Review> {
  const [owner, name] = target.repo.split("/");
  const number = z.int().positive().parse(target.number);

  const query = `query PrivateReview($owner:String!,$name:String!){
    repository(owner:$owner,name:$name){
      databaseId nameWithOwner
      pullRequest(number:${number}){
        id number headRefOid baseRefOid mergeable updatedAt state isDraft reviewDecision mergedAt mergeCommit{oid}
        reviewThreads(first:50){
          pageInfo{hasNextPage}
          nodes{id isResolved isOutdated comments(first:20){
            pageInfo{hasNextPage}
            nodes{id author{login} url updatedAt bodyText state}
          }}
        }
      }
    }
  }`;

  signal.throwIfAborted();

  const raw = await read(
    ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`],
    signal,
  );

  signal.throwIfAborted();
  const { repository } = result.parse(JSON.parse(raw)).data;
  const pr = repository.pullRequest;

  if (
    repository.databaseId !== target.repositoryId ||
    repository.nameWithOwner.toLowerCase() !== target.repo.toLowerCase() ||
    pr.number !== number ||
    pr.id !== target.prNodeId ||
    pr.headRefOid !== target.head
  )
    throw new Error("The pull request changed. Refresh the watch.");

  return {
    state:
      pr.state === "MERGED"
        ? "merged"
        : pr.state === "CLOSED"
          ? "closed"
          : pr.isDraft
            ? "draft"
            : "open",
    merge:
      pr.state === "MERGED" && pr.mergeCommit && pr.mergedAt
        ? { sha: pr.mergeCommit.oid, at: pr.mergedAt }
        : null,
    failures:
      pr.state === "OPEN" && pr.mergeable === "CONFLICTING"
        ? [
            {
              kind: "conflict",
              id: pr.id,
              revision: pr.headRefOid + ":" + pr.baseRefOid,
              summary: "The pull request conflicts with its base branch.",
              at: Date.parse(pr.updatedAt),
              url: `https://github.com/${target.repo}/pull/${number}`,
            },
          ]
        : [],
    review: pr.reviewDecision ?? "No review decision",
    complete:
      !pr.reviewThreads.pageInfo.hasNextPage &&
      pr.reviewThreads.nodes.every(
        (thread) => thread.isResolved || thread.isOutdated || !thread.comments.pageInfo.hasNextPage,
      ),
    threads: pr.reviewThreads.nodes.map((thread) => ({
      id: thread.id,
      resolved: thread.isResolved,
      comments: thread.comments.nodes.map((comment) => ({
        id: comment.id,
        revision: comment.updatedAt,
        at: Date.parse(comment.updatedAt),
        author: comment.author?.login ?? "",
        url: comment.url,
        summary: comment.bodyText.slice(0, 4096),
        superseded: thread.isOutdated || comment.state !== "SUBMITTED",
      })),
    })),
  };
}
