import { z } from "zod";

const oid = z.string().regex(/^[0-9a-f]{40}$/);

const branch = z.string().min(1);

const pull = z.object({ number: z.number().int().positive(), branch, base: branch });

const open = pull.extend({ updatedAt: z.iso.datetime() }).strict();

const merged = pull.extend({ head: oid, mergedAt: z.iso.datetime() });

export const gitRetentionEvidenceSchema = z
  .object({
    repo: z.string().min(1),
    defaultBranch: branch,
    defaultHead: oid,
    open: z.array(open).max(100),
    merged: z.array(merged.extend({ merge: oid, live: z.boolean() }).strict()).max(100),
    hasOlderMerges: z.boolean(),
  })
  .strict();

const gitRetentionQuery = `query GitRetentionEvidence($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    defaultBranchRef { name target { oid } }
    open: pullRequests(first: 100, states: [OPEN]) {
      nodes { number branch: headRefName base: baseRefName updatedAt }
      pageInfo { hasNextPage }
    }
    merged: pullRequests(first: 100, states: [MERGED], orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number branch: headRefName base: baseRefName mergedAt head: headRefOid
        headRepository { nameWithOwner }
        headRef { name target { oid } branchProtectionRule { id } }
        mergeCommit { oid }
      }
      pageInfo { hasNextPage }
    }
  }
}`;

export function gitRetentionArgs(repo: string) {
  const [owner, name] = repo.split("/");

  return [
    "api",
    "graphql",
    "--hostname",
    "github.com",
    "-f",
    `query=${gitRetentionQuery}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
  ];
}

export function branchListArgs(repo: string) {
  return [
    "api",
    `repos/${repo}/branches?per_page=100`,
    "--hostname",
    "github.com",
    "--paginate",
    "--slurp",
  ];
}

const branchPages = z
  .array(
    z
      .array(
        z.object({
          name: branch,
          commit: z.object({ sha: oid }),
          protected: z.boolean(),
        }),
      )
      .max(100),
  )
  .min(1);

export function verifyBranchList(
  evidence: z.infer<typeof gitRetentionEvidenceSchema>,
  raw: string,
) {
  const pages = branchPages.parse(JSON.parse(raw));

  if (pages.slice(0, -1).some((page) => page.length !== 100))
    throw new Error("Incomplete GitHub branch list.");
  const branches = pages.flat();
  const byName = new Map(branches.map((ref) => [ref.name, ref]));

  if (
    byName.size !== branches.length ||
    byName.get(evidence.defaultBranch)?.commit.sha !== evidence.defaultHead
  )
    throw new Error("Branch list changed during Git cleanup verification.");

  const blocked = new Set<string>();

  for (const pr of evidence.merged) {
    const current = byName.get(pr.branch);

    if (pr.live ? current?.commit.sha !== pr.head || current.protected : current !== undefined)
      blocked.add(pr.branch);
  }

  return { ...evidence, merged: evidence.merged.filter((pr) => !blocked.has(pr.branch)) };
}

export const gitRetentionResult = z.union([
  gitRetentionEvidenceSchema,
  z.object({ repo: z.string().min(1), blocked: z.enum(["excluded", "app-access"]) }).strict(),
]);

const pageInfo = z.object({ hasNextPage: z.boolean() });

const target = z.object({ oid });

const nameWithOwner = z.string().min(1);

const response = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({
    repository: z.object({
      nameWithOwner,
      defaultBranchRef: z.object({ name: branch, target }),
      open: z.object({ nodes: z.array(open).max(100), pageInfo }),
      merged: z.object({
        pageInfo,
        nodes: z
          .array(
            merged.extend({
              headRepository: z.object({ nameWithOwner }).nullable(),
              headRef: z
                .object({
                  name: branch,
                  target: target.nullable(),
                  branchProtectionRule: z.object({ id: z.string() }).nullable(),
                })
                .nullable(),
              mergeCommit: target.nullable(),
            }),
          )
          .max(100),
      }),
    }),
  }),
});

export function gitRetentionEvidence(repo: string, raw: string) {
  const { repository } = response.parse(JSON.parse(raw)).data;
  const key = repo.toLowerCase();

  if (repository.nameWithOwner.toLowerCase() !== key)
    throw new Error("The GitHub repository changed since discovery.");

  if (repository.open.pageInfo.hasNextPage)
    throw new Error("GitHub has more than 100 open pull requests. Cannot verify every branch.");

  return {
    repo,
    defaultBranch: repository.defaultBranchRef.name,
    defaultHead: repository.defaultBranchRef.target.oid,
    open: repository.open.nodes,
    merged: repository.merged.nodes.flatMap(({ headRepository, headRef, mergeCommit, ...pr }) => {
      if (headRepository?.nameWithOwner.toLowerCase() !== key || !mergeCommit) return [];

      if (
        headRef &&
        (headRef.name !== pr.branch ||
          headRef.target?.oid !== pr.head ||
          headRef.branchProtectionRule !== null)
      )
        return [];

      return [{ ...pr, merge: mergeCommit.oid, live: headRef !== null }];
    }),
    hasOlderMerges: repository.merged.pageInfo.hasNextPage,
  };
}
