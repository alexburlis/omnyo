import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { PullRequestSnapshot } from "../db/work-store";

export type GhFailure = {
  ok: false;
  kind: "missing" | "signed_out" | "http" | "timeout";
  message: string;
  stdout?: string;
};

export type GhResult = { ok: true; stdout: string } | GhFailure;

export interface GhRunner {
  run(
    args: string[],
    options: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<GhResult>;
}

export type GitHubPullRequestSnapshot = PullRequestSnapshot & {
  reviewProof: { head: string; reviewed: boolean } | null;
  reviewRequestsComplete: boolean;
  reviewRequests: Array<{
    kind: "user" | "team";
    login: string;
    requestedAt: string | null;
  }>;
};

export function ghFailureMessage(kind: GhFailure["kind"]): string {
  switch (kind) {
    case "missing":
      return "GitHub CLI unavailable on the server";
    case "signed_out":
      return "GitHub CLI is signed out on the server";
    case "http":
      return "PR status unavailable";
    case "timeout":
      return "GitHub did not answer in time";
  }
}

function failure(kind: GhFailure["kind"]): GhFailure {
  return { ok: false, kind, message: ghFailureMessage(kind) };
}

let resolvedGhBinary: Promise<string | GhFailure> | undefined;

export function resetGhBinaryCacheForTests(): void {
  resolvedGhBinary = undefined;
}

export function createGhRunner(token?: string): GhRunner {
  function execute(
    file: string,
    args: string[],
    options: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<GhResult> {
    const auth = args[0] === "auth" && args[1] === "status";

    return new Promise((resolve) => {
      execFile(
        file,
        args,
        {
          signal: options.signal,
          timeout: options.timeoutMs ?? 30_000,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          env: token
            ? {
                PATH: process.env.PATH,
                SystemRoot: process.env.SystemRoot,
                ...(args[0] === "--version" ? {} : { GH_TOKEN: token }),
                GH_CONFIG_DIR: join(tmpdir(), `omnyo-work-${randomUUID()}`),
                GH_HOST: "github.com",
                GH_PROMPT_DISABLED: "1",
                GH_PAGER: "cat",
              }
            : {
                ...process.env,
                GH_HOST: "github.com",
                GH_PROMPT_DISABLED: "1",
              },
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({
              ok: true,
              stdout: auth
                ? ""
                : token
                  ? stdout.split(token).join("[redacted]")
                  : stdout,
            });

            return;
          }

          const kind =
            error.code === "ENOENT"
              ? "missing"
              : error.killed || error.code === "ABORT_ERR"
                ? "timeout"
                : (auth && error.code === 1) || stderr.includes("gh auth login")
                  ? "signed_out"
                  : "http";

          if (auth) {
            resolve(failure(kind));

            return;
          }

          resolve({
            ...failure(kind),
            ...(token ? {} : { stdout }),
          });
        },
      );
    });
  }

  async function resolveBinary(): Promise<string | GhFailure> {
    for (const candidate of [
      "gh",
      "/opt/homebrew/bin/gh",
      "/usr/local/bin/gh",
    ]) {
      const result = await execute(candidate, ["--version"], {
        timeoutMs: 5_000,
      });

      if (result.ok) return candidate;

      if (result.kind !== "missing") return result;
    }

    return failure("missing");
  }

  return {
    async run(args, options) {
      if (token && !workReadScope(args)) return failure("http");
      resolvedGhBinary ??= resolveBinary().then((result) => {
        if (typeof result !== "string") {
          resolvedGhBinary = undefined;
        }

        return result;
      });
      const resolved = await resolvedGhBinary;

      if (typeof resolved !== "string") return resolved;

      return execute(resolved, args, options);
    },
  };
}

export interface GitHubAppTokenProvider {
  status(): Promise<{
    connected: boolean;
    repositories: string[];
    appSlug: string | null;
    personalFallbackAllowed: boolean;
  }>;
  issue(input: {
    repository: string;
    operation: "pr-read" | "deployments-read";
    runId: string;
  }): Promise<{
    token: string;
    expiresAt: string;
    appId: string;
    appSlug: string;
  }>;
}

export const deploymentFields = `databaseId deployments(environments: [$env], last: 30, orderBy: { field: CREATED_AT, direction: ASC }) {
  nodes { databaseId environment commitOid createdAt statuses(first: 10) { nodes { state createdAt environmentUrl } } }
}`;

export const environmentFields = "environments(first: 50) { nodes { name } }";

export const deploymentSourceFields = `databaseId ${environmentFields}
    deployments(environments: [$env], last: 1) {
      nodes { createdAt statuses(first: 10) { nodes { state } } }
    }`;

export function buildRepositoryQuery(
  fields: string,
  withEnvironment: boolean,
): string {
  return `query($owner: String!, $name: String!${withEnvironment ? ", $env: String!" : ""}) {
    repository(owner: $owner, name: $name) { ${fields} }
  }`;
}

function workReadScope(args: string[]): {
  repository: string;
  operation: "pr-read" | "deployments-read";
} | null {
  if (
    args.length === 4 &&
    args[0] === "api" &&
    args[2] === "--jq" &&
    args[3] === ".status"
  ) {
    const comparison =
      /^repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/compare\/[a-fA-F0-9]+\.\.\.[a-fA-F0-9]+$/.exec(
        args[1] ?? "",
      );

    return comparison?.[1] &&
      !comparison[1].split("/").some((part) => part === "." || part === "..")
      ? { repository: comparison[1], operation: "deployments-read" }
      : null;
  }

  if (
    (args.length !== 8 && args.length !== 10) ||
    args[0] !== "api" ||
    args[1] !== "graphql" ||
    args[2] !== "-f" ||
    args[4] !== "-f" ||
    args[6] !== "-f"
  )
    return null;
  const owner = /^owner=([A-Za-z0-9_.-]+)$/.exec(args[5] ?? "")?.[1];
  const name = /^name=([A-Za-z0-9_.-]+)$/.exec(args[7] ?? "")?.[1];

  if (
    !owner ||
    !name ||
    [owner, name].some((part) => part === "." || part === "..")
  )
    return null;
  const repository = `${owner}/${name}`;
  const query = args[3]?.slice(6);

  if (!args[3]?.startsWith("query=")) return null;

  const numbers = [...(query ?? "").matchAll(/pr(\d+): pullRequest/g)].map(
    (match) => Number(match[1]),
  );

  if (
    args.length === 8 &&
    numbers.length > 0 &&
    numbers.length <= 25 &&
    numbers.every((n) => Number.isSafeInteger(n) && n > 0) &&
    query === buildPullRequestQuery(numbers)
  )
    return { repository, operation: "pr-read" };
  const withEnvironment = args.length === 10;

  if (
    withEnvironment &&
    (args[8] !== "-f" ||
      !args[9]?.startsWith("env=") ||
      !args[9].slice(4).trim() ||
      args[9].slice(4).length > 255)
  )
    return null;

  const fields = withEnvironment
    ? [deploymentFields, deploymentSourceFields]
    : [environmentFields];

  return fields.some(
    (field) => query === buildRepositoryQuery(field, withEnvironment),
  )
    ? { repository, operation: "deployments-read" }
    : null;
}

export function createWorkGitHubRunner(
  api: PluginApi,
  legacy: GhRunner,
): GhRunner {
  const server: PluginApi["server"] & {
    experimental_githubApp?: GitHubAppTokenProvider;
  } = api.server;

  const provider = server.experimental_githubApp;

  return {
    async run(args, options) {
      const auth =
        args.length === 4 &&
        args.join(" ") === "auth status --hostname github.com";

      const scope = workReadScope(args);

      if (!auth && !scope) return failure("http");

      if (!provider) return failure("signed_out");

      try {
        const status = await provider.status();

        if (!status.connected) {
          return status.personalFallbackAllowed
            ? legacy.run(args, options)
            : failure("signed_out");
        }

        if (auth) return { ok: true, stdout: "" };

        if (
          !scope ||
          !status.repositories.some(
            (repo) => repo.toLowerCase() === scope.repository.toLowerCase(),
          )
        )
          return failure("http");

        const grant = await provider.issue({
          ...scope,
          runId: `tasks-work-${randomUUID()}`,
        });

        if (
          !grant.token ||
          !Number.isFinite(Date.parse(grant.expiresAt)) ||
          Date.parse(grant.expiresAt) <= Date.now()
        )
          return failure("signed_out");

        return await createGhRunner(grant.token).run(args, options);
      } catch {
        return failure("http");
      }
    },
  };
}

export async function ghAuthStatus(runner: GhRunner): Promise<{
  status: "ready" | "gh_missing" | "gh_signed_out" | "error";
  message: string | null;
}> {
  const result = await runner.run(
    ["auth", "status", "--hostname", "github.com"],
    {},
  );

  if (result.ok) return { status: "ready", message: null };

  return {
    status:
      result.kind === "missing"
        ? "gh_missing"
        : result.kind === "signed_out"
          ? "gh_signed_out"
          : "error",
    message: ghFailureMessage(result.kind),
  };
}

export function parseGitHubPullRequestUrl(
  value: string,
): { repo: string; number: number } | null {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port ||
    url.username ||
    url.password
  )
    return null;

  const match =
    /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)\/?$/.exec(
      url.pathname,
    );

  if (!match) return null;
  const number = Number(match[3]);

  if (!Number.isSafeInteger(number)) return null;

  return { repo: `${match[1]}/${match[2]}`, number };
}

export function buildPullRequestQuery(numbers: number[]): string {
  if (numbers.some((number) => !Number.isSafeInteger(number) || number < 1))
    throw new Error("Invalid pull request number");

  return `query($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      ${numbers.map((number) => `pr${number}: pullRequest(number: ${number}) { ...WorkPr }`).join("\n")}
    }
  }
  fragment WorkPr on PullRequest {
    id repository { databaseId }
    reviewThreads(first: 20) { pageInfo { hasNextPage } nodes { id isResolved } }
    number url title state isDraft mergedAt updatedAt headRefName baseRefName reviewDecision
    headRefOid
    reviews(last: 50) { pageInfo { hasPreviousPage } nodes { id url state submittedAt commit { oid } } }
    mergeCommit { oid }
    reviewRequests(first: 20) { pageInfo { hasNextPage } nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } } } }
    timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) {
      nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } } } }
    }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) {
      totalCount checkRunCountsByState { state count } statusContextCountsByState { state count }
    } } } } }
  }`;
}

const reviewerSchema = z.discriminatedUnion("__typename", [
  z.object({ __typename: z.literal("User"), login: z.string() }),
  z.object({ __typename: z.literal("Team"), slug: z.string() }),
  z.object({ __typename: z.literal("Mannequin") }),
]);

const countSchema = z.object({
  state: z.string(),
  count: z.number().int().nonnegative(),
});

const nodeSchema = z.object({
  id: z.string().min(1).optional(),
  repository: z.object({ databaseId: z.int().positive() }).optional(),
  reviewThreads: z
    .object({
      pageInfo: z.object({ hasNextPage: z.boolean() }),
      nodes: z.array(z.object({ id: z.string(), isResolved: z.boolean() })),
    })
    .optional(),
  number: z.number().int().positive(),
  url: z.string().optional(),
  headRefOid: z.string().optional(),
  reviews: z
    .object({
      pageInfo: z.object({ hasPreviousPage: z.boolean() }).optional(),
      nodes: z.array(
        z
          .object({
            id: z.string().optional(),
            url: z.string().optional(),
            state: z.string(),
            submittedAt: z.string().nullable(),
            commit: z.object({ oid: z.string() }).nullish(),
          })
          .nullable(),
      ),
    })
    .nullish(),
  title: z.string(),
  state: z.enum(["OPEN", "MERGED", "CLOSED"]),
  isDraft: z.boolean(),
  mergedAt: z.string().nullable(),
  updatedAt: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  reviewDecision: z.string().nullable(),
  mergeCommit: z.object({ oid: z.string() }).nullable(),
  reviewRequests: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean() }).optional(),
    nodes: z.array(
      z.object({ requestedReviewer: reviewerSchema.nullable() }).nullable(),
    ),
  }),
  timelineItems: z.object({
    nodes: z.array(
      z
        .object({
          createdAt: z.string().optional(),
          requestedReviewer: z
            .object({ __typename: z.string(), login: z.string().optional() })
            .nullable()
            .optional(),
        })
        .nullable(),
    ),
  }),
  commits: z.object({
    nodes: z.array(
      z
        .object({
          commit: z.object({
            statusCheckRollup: z
              .object({
                state: z.string(),
                contexts: z.object({
                  totalCount: z.number().int().nonnegative(),
                  checkRunCountsByState: z.array(countSchema),
                  statusContextCountsByState: z.array(countSchema),
                }),
              })
              .nullable(),
          }),
        })
        .nullable(),
    ),
  }),
});

const failedRuns = new Set([
  "FAILURE",
  "ERROR",
  "TIMED_OUT",
  "CANCELLED",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);

const failedContexts = new Set(["FAILURE", "ERROR"]);

export function parsePullRequestNode(
  value: unknown,
  expected?: { repo: string; number: number },
): GitHubPullRequestSnapshot {
  const node = nodeSchema.parse(value);
  const identity = node.url && parseGitHubPullRequestUrl(node.url);

  if (
    expected &&
    (node.number !== expected.number ||
      (node.url &&
        (!identity ||
          identity.number !== expected.number ||
          identity.repo.toLowerCase() !== expected.repo.toLowerCase())))
  )
    throw new Error("Unexpected pull request identity");
  const reviews = node.reviews;
  const head = node.headRefOid;

  const verified =
    expected &&
    identity &&
    node.number === expected.number &&
    identity.number === expected.number &&
    identity.repo.toLowerCase() === expected.repo.toLowerCase() &&
    head &&
    /^[0-9a-f]{40}$/u.test(head) &&
    reviews &&
    reviews.pageInfo?.hasPreviousPage === false &&
    reviews.nodes.every(
      (review) =>
        review &&
        (review.state === "PENDING" ||
          (review.commit &&
            /^[a-f0-9]{40}$/u.test(review.commit.oid) &&
            review.submittedAt &&
            Number.isFinite(Date.parse(review.submittedAt)) &&
            [
              "APPROVED",
              "COMMENTED",
              "CHANGES_REQUESTED",
              "DISMISSED",
            ].includes(review.state))),
    );

  const reviewProof =
    verified && head && reviews
      ? {
          head,
          reviewed: reviews.nodes.some(
            (r) => r?.state !== "PENDING" && r?.commit?.oid === head,
          ),
        }
      : null;

  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup;
  const reviewRequests: GitHubPullRequestSnapshot["reviewRequests"] = [];

  for (const request of node.reviewRequests.nodes) {
    const reviewer = request?.requestedReviewer;

    if (!reviewer || reviewer.__typename === "Mannequin") continue;
    let requestedAt: string | null = null;

    if (reviewer.__typename === "User") {
      for (const event of node.timelineItems.nodes) {
        if (
          event?.requestedReviewer?.__typename === "User" &&
          event.requestedReviewer.login?.toLowerCase() ===
            reviewer.login.toLowerCase() &&
          event.createdAt &&
          Number.isFinite(Date.parse(event.createdAt)) &&
          (requestedAt === null || event.createdAt > requestedAt)
        )
          requestedAt = event.createdAt;
      }
    }

    reviewRequests.push({
      kind: reviewer.__typename === "User" ? "user" : "team",
      login: reviewer.__typename === "User" ? reviewer.login : reviewer.slug,
      requestedAt,
    });
  }

  const reviewRequestsComplete =
    node.reviewRequests.pageInfo?.hasNextPage === false &&
    node.reviewRequests.nodes.every((request) => !!request?.requestedReviewer);

  return {
    repositoryId: node.repository?.databaseId ?? null,
    prNodeId: node.id ?? null,
    reviewSummary: JSON.stringify({
      submitted:
        reviews?.nodes.flatMap((review) => {
          if (
            !review?.submittedAt ||
            !review.id ||
            !review.url ||
            review.state === "PENDING"
          )
            return [];
          const { id, url, submittedAt, state } = review;

          return [{ id, url, submittedAt, state }];
        }) ?? null,
      unresolved:
        node.reviewThreads?.nodes
          .filter((thread) => !thread.isResolved)
          .map((thread) => thread.id) ?? null,
      threadsComplete: node.reviewThreads?.pageInfo.hasNextPage === false,
      requestsComplete: reviewRequestsComplete,
    }),
    title: node.title,
    state:
      node.state === "MERGED"
        ? "merged"
        : node.state === "CLOSED"
          ? "closed"
          : node.isDraft
            ? "draft"
            : "open",
    headRef: node.headRefName,
    baseRef: node.baseRefName,
    mergeCommitSha: node.mergeCommit?.oid ?? null,
    mergedAt: node.mergedAt,
    checksState: !rollup
      ? "none"
      : rollup.state === "SUCCESS"
        ? "passing"
        : rollup.state === "FAILURE" || rollup.state === "ERROR"
          ? "failing"
          : "pending",
    checksFailed: rollup
      ? rollup.contexts.checkRunCountsByState
          .filter((count) => failedRuns.has(count.state))
          .reduce((sum, count) => sum + count.count, 0) +
        rollup.contexts.statusContextCountsByState
          .filter((count) => failedContexts.has(count.state))
          .reduce((sum, count) => sum + count.count, 0)
      : 0,
    checksTotal: rollup?.contexts.totalCount ?? 0,
    reviewDecision: node.reviewDecision,
    ghUpdatedAt: node.updatedAt,
    reviewRequests,
    reviewProof,
    reviewRequestsComplete,
  };
}

const responseSchema = z.object({
  data: z
    .object({ repository: z.record(z.string(), z.unknown()).nullable() })
    .nullable()
    .optional(),
  errors: z
    .array(
      z.object({ path: z.array(z.union([z.string(), z.number()])).optional() }),
    )
    .optional(),
});

export async function fetchPullRequests(
  runner: GhRunner,
  repo: string,
  numbers: number[],
  signal?: AbortSignal,
): Promise<Map<number, GitHubPullRequestSnapshot | GhFailure>> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))
    throw new Error("Invalid GitHub repository");
  const [owner, name] = repo.split("/");
  const unique = [...new Set(numbers)];
  const results = new Map<number, GitHubPullRequestSnapshot | GhFailure>();

  for (let offset = 0; offset < unique.length; offset += 25) {
    const chunk = unique.slice(offset, offset + 25);

    const result = await runner.run(
      [
        "api",
        "graphql",
        "-f",
        `query=${buildPullRequestQuery(chunk)}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
      ],
      { signal },
    );

    let parsed: z.infer<typeof responseSchema> | undefined;

    try {
      parsed = responseSchema.parse(JSON.parse(result.stdout ?? ""));
    } catch {}

    const repository = parsed?.data?.repository;
    const errors = parsed?.errors ?? [];

    const wholeChunkError = errors.some(
      (error) =>
        error.path?.[0] !== "repository" || typeof error.path?.[1] !== "string",
    );

    const failedAliases = new Set(errors.map((error) => error.path?.[1]));

    for (const number of chunk) {
      const alias = `pr${number}`;
      const node = repository?.[alias];

      if (!repository || !node || wholeChunkError || failedAliases.has(alias)) {
        results.set(number, failure(result.ok ? "http" : result.kind));
        continue;
      }

      try {
        results.set(number, parsePullRequestNode(node, { repo, number }));
      } catch {
        results.set(number, failure("http"));
      }
    }
  }

  return results;
}
