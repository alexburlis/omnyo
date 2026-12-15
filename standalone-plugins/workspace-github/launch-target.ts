import { z } from "zod";
import { verifiedPullSource } from "./bot-checks.js";
import { headSchema, type PullHead } from "./launch-claims.js";

type Read = (endpoint: string) => Promise<z.infer<ReturnType<typeof z.json>>>;

const number = z.int().positive();

export const githubItemUrl =
  /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)(?:[/?#]|$)/iu;

const repository = z.object({ id: number, full_name: z.string() });

const pull = z.object({
  number,
  state: z.literal("open"),
  draft: z.literal(false),
  base: z.object({ repo: repository }),
  head: z.object({ sha: headSchema.shape.head, ref: z.string().min(1), repo: repository }),
});

const run = z.object({
  id: number,
  head_sha: z.string().min(1),
  head_branch: z.string().min(1),
  event: z.string(),
  status: z.literal("completed"),
  conclusion: z.enum(["failure", "timed_out", "startup_failure", "action_required"]),
  repository,
  head_repository: repository,
  pull_requests: z.array(z.object({ number })),
});

function held(): never {
  throw new Error("Cannot verify the current pull request and commit. Refresh the check.");
}

async function currentPull(read: Read, repo: string, prNumber: number) {
  const found = pull.parse(
    await read(`repos/${headSchema.shape.repo.parse(repo)}/pulls/${number.parse(prNumber)}`),
  );

  if (
    !verifiedPullSource(found) ||
    found.number !== prNumber ||
    found.base.repo.full_name.toLowerCase() !== repo.toLowerCase()
  )
    held();

  return found;
}

export async function verifyHead(read: Read, target: PullHead) {
  const live = await currentPull(read, target.repo, target.prNumber);

  if (live.base.repo.id !== target.repositoryId || live.head.sha !== target.head) held();
}

// A default branch push and a genuine issue retain their original event identity.
// Missing, truncated or contradictory PR evidence must not become a non-PR event.
export async function resolveAutoTarget(
  read: Read,
  context: Record<string, z.infer<ReturnType<typeof z.json>>>,
): Promise<PullHead | null> {
  const repo = headSchema.shape.repo.parse(context.githubRepository);
  const eventKey = z.string().min(1).parse(context.eventKey);
  const url = z.string().catch("").parse(context.eventUrl);

  const parts = githubItemUrl.exec(url);

  if (parts && parts[1]!.toLowerCase() !== repo.toLowerCase()) held();
  let prNumber = parts?.[2] === "pull" ? number.parse(Number(parts[3])) : undefined;
  const sha = z.string().catch("").parse(context.headSha);
  let source: z.infer<typeof run> | undefined;

  if (context.eventKind === "ci-failure" || context.workflowRunId || eventKey.startsWith("ci:")) {
    const id = number.parse(Number(context.workflowRunId));
    source = run.parse(await read(`repos/${repo}/actions/runs/${id}`));

    if (
      source.id !== id ||
      source.repository.full_name.toLowerCase() !== repo.toLowerCase() ||
      source.head_sha !== sha ||
      context.headBranch !== source.head_branch ||
      source.pull_requests.length > 1
    )
      held();
    const linked = source.pull_requests[0]?.number;

    if (linked && prNumber && linked !== prNumber) held();
    prNumber = linked ?? prNumber;

    if (
      !prNumber &&
      source.event === "push" &&
      source.head_repository.id === source.repository.id &&
      source.head_repository.full_name.toLowerCase() === repo.toLowerCase()
    ) {
      const meta = repository
        .extend({ default_branch: z.string() })
        .parse(await read(`repos/${repo}`));

      if (meta.id === source.repository.id && meta.default_branch === source.head_branch)
        return null;
    }
  } else if (parts?.[2] === "issues") {
    const id = number.parse(Number(parts[3]));

    const issue = z
      .object({ number, pull_request: z.unknown().optional() })
      .parse(await read(`repos/${repo}/issues/${id}`));

    if (issue.number !== id) held();

    if (!issue.pull_request && context.eventReason !== "review_requested" && !sha) return null;
    prNumber = id;
  }

  const byBranch = !prNumber;

  if (!prNumber) {
    if (!sha || !z.string().min(1).safeParse(context.headBranch).success) held();
    const owner = (source?.head_repository.full_name ?? repo).split("/")[0];
    const query = encodeURIComponent(`${owner}:${context.headBranch}`);

    const matches = z
      .array(z.object({ number }))
      .length(1)
      .safeParse(await read(`repos/${repo}/pulls?state=open&head=${query}&per_page=100`));

    if (!matches.success) held();
    prNumber = matches.data[0]!.number;
  }

  const live = await currentPull(read, repo, prNumber);

  if (
    (sha && live.head.sha !== sha) ||
    (byBranch && live.head.ref !== context.headBranch) ||
    (source &&
      (live.base.repo.id !== source.repository.id ||
        live.head.repo.id !== source.head_repository.id ||
        live.head.ref !== source.head_branch))
  )
    held();

  return { repo, repositoryId: live.base.repo.id, prNumber, head: live.head.sha };
}
