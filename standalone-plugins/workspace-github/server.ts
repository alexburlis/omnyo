import { withReviewWorkers } from "./review-workers.js";
import { bindReviewWatch } from "./review-watch.js";
import {
  createReviewFollowUp,
  followContract,
  followMigration,
  reviewPrincipal,
} from "./review-follow-up.js";
import {
  GitHubMentions,
  mentionGroupSchema,
  mentionMigrations,
  type MentionAuthority,
} from "./mentions.js";
import { personalResponse } from "./mention-source.js";
import { AppReadError } from "./gh-failure.js";
import {
  applyReview,
  changedPaths,
  checkRevision,
  contextSchema,
  decision,
  focusPrompt,
  reviewContext,
  reviewFocus,
  revision,
  type ReviewFocus,
} from "./pull-review.js";
import { GitHubAppAccess, githubAppProvider, RepositoryNotAuthorized } from "./github-app.js";
import {
  launchMigrations,
  protectedCommand,
  protectedResult,
  launchViewSchema,
} from "./launch-claims.js";
import { machineStart } from "./launch-coordinator.js";
import {
  gitRetentionEvidence,
  gitRetentionResult,
  gitRetentionArgs,
  branchListArgs,
  verifyBranchList,
} from "./git-retention.js";
import { triage } from "./launchpad.js";
import { watchContract } from "./bot-watch-contract.js";
import { createPrWatches, watchAccess } from "./bot-watch.js";
import { githubWatchConnection } from "./bot-watch-github.js";
import { watchMigration } from "./bot-watch-store.js";
import { assertNever } from "./assert-never.js";
import {
  GithubAutoSolve,
  githubAutoSolveInvocationSchema,
  githubWorkflowAuthorizationSchema,
  githubWorkflowLogSchema,
  githubWorkflowObservationSchema,
  type GithubRepoLocation,
} from "./auto-solve.js";
import { discoveryContract, draftSignals } from "./host-contract.js";
import { draftContract } from "./bot-draft-contract.js";
import { draftMigrations } from "./bot-draft-publication.js";
import { privateDraftAuthority } from "./bot-draft-authority.js";
import { createDraftHandlers } from "./bot-draft-rpc.js";
import {
  CLOSED_ISSUE_PAGE,
  CLOSED_PR_PAGE,
  ISSUE_PAGE,
  PR_PAGE,
  SYNC_INTERVAL_MINUTES,
} from "./limits.js";
import {
  defineRpcContract,
  PluginCliError,
  cliCommand,
  defineCli,
  type PluginApi,
  type ExperimentalPluginRpcHandlerContext,
  type PluginCliResult,
} from "@omnyo/plugin-sdk";
import { z } from "zod";

const SYNC_INTERVAL_MS = SYNC_INTERVAL_MINUTES * 60_000;

const SYNC_RETRY_MAX_MS = 5 * 60_000;

const SYNC_RETRY_BASE_MS = 30_000;

const MERGE_RECHECK_LIMIT = 40;

const MERGE_RECHECK_DELAY_MS = 4_000;

const REPO_NAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+$/;

export function isRepoName(value: string): boolean {
  if (!REPO_NAME_PATTERN.test(value)) return false;
  const [, name] = value.split("/");

  return name !== undefined && name !== "." && name !== ".." && !name.startsWith("-");
}

export const repoNameSchema = z
  .string()
  .refine(isRepoName, 'Invalid repository name; expected "owner/repo".');

const itemNumberSchema = z.number().int().positive();

const itemInputSchema = z.object({ repo: repoNameSchema, number: itemNumberSchema }).strict();

const reviewedInput = itemInputSchema.extend({ head: revision, base: revision });

const mergeMethodSchema = z.enum(["squash", "merge", "rebase"]);

const itemActionsSchema = z
  .object({
    canClose: z.boolean(),
    canReopen: z.boolean(),
    canMerge: z.boolean(),
    mergeMethods: z.array(mergeMethodSchema),
    headOid: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .nullable(),
    mergeBlockReason: z.string().nullable(),
  })
  .strict();

const nonBlankStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0, "must not be blank");

const repoInfoSchema = z
  .object({ repo: repoNameSchema, projectId: z.string().nullable() })
  .strict();

const pullReviewSchema = z.enum([
  "changes-requested",
  "conflicts",
  "review-required",
  "approved",
  "draft",
  "open",
]);

const checkRollupSchema = z.enum(["success", "failure", "pending"]);

const reviewerSchema = z
  .object({
    login: z.string().min(1),
    state: z.enum(["approved", "changes-requested", "commented", "requested"]),
  })
  .strict();

const itemMetaFields = {
  createdAt: z.string().optional(),
  closedAt: z.string().optional(),
  mergedAt: z.string().optional(),
  comments: z.number().int().nonnegative().optional(),
  labelColors: z.record(z.string(), z.string().regex(/^[0-9a-fA-F]{6}$/)).optional(),
  headRef: z.string().optional(),
  baseRef: z.string().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  changedFiles: z.number().int().nonnegative().optional(),
  checks: checkRollupSchema.optional(),
  reviewers: z.array(reviewerSchema).optional(),
  linkedIssues: z
    .array(z.object({ repo: repoNameSchema, number: itemNumberSchema }).strict())
    .optional(),
};

const storedMetaSchema = z.object(itemMetaFields);

type ItemMeta = z.infer<typeof storedMetaSchema>;

const itemSchema = z
  .object({
    repo: repoNameSchema,
    number: itemNumberSchema,
    kind: z.enum(["issue", "pr"]),
    title: z.string(),
    state: z.string(),
    author: z.string(),
    labels: z.array(z.string()),
    assignees: z.array(z.string()),
    url: z.string(),
    body: z.string(),
    updatedAt: z.string(),
    pullReview: pullReviewSchema.optional(),
    pullMerge: z.string().optional(),
    ...itemMetaFields,
  })
  .strict();

const syncResultSchema = z
  .object({
    repos: z.number().int().nonnegative(),
    items: z.number().int().nonnegative(),
  })
  .strict();

const okResultSchema = z.object({ ok: z.literal(true) }).strict();

function sliceUtf16Head(value: string, maxChars: number): string {
  let end = Math.min(value.length, Math.max(0, maxChars));

  if (end > 0) {
    const high = value.charCodeAt(end - 1);
    const low = value.charCodeAt(end);

    if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
      end -= 1;
    }
  }

  return value.slice(0, end);
}

const commentSchema = z
  .object({ author: z.string(), body: z.string(), createdAt: z.string() })
  .strict();

const threadLinkSchema = z
  .object({
    kind: z.enum(["issue", "pr"]),
    repo: repoNameSchema,
    number: itemNumberSchema,
    threadId: z.string().min(1),
    createdAt: z.string(),
  })
  .strict();

const pullSchema = z
  .object({
    repo: repoNameSchema,
    number: itemNumberSchema,
    title: z.string(),
    state: z.string(),
    author: z.string(),
    body: z.string(),
    url: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    baseRefName: z.string(),
    headRefName: z.string(),
    headRefOid: z.string().optional(),
    baseRefOid: z.string().optional(),
    additions: z.number().nonnegative(),
    deletions: z.number().nonnegative(),
    changedFiles: z.number().int().nonnegative(),
    labels: z.array(z.string()),
    assignees: z.array(z.string()),
    reviewDecision: z.string(),
    mergeStateStatus: z.string(),
    reviewRequests: z.array(z.string()),
    checks: z.array(
      z
        .object({
          name: z.string(),
          status: z.enum(["success", "failure", "pending", "neutral"]),
          url: z.string(),
        })
        .strict(),
    ),
    comments: z.array(commentSchema),
    reviews: z.array(
      z
        .object({
          author: z.string(),
          state: z.string(),
          body: z.string(),
          createdAt: z.string(),
        })
        .strict(),
    ),
    reviewThreads: z.array(
      z
        .object({
          id: z.number().int().positive().optional(),
          side: z.enum(["LEFT", "RIGHT"]).nullish(),
          originalLine: z.number().nullish(),
          path: z.string(),
          line: z.number().int().nonnegative().nullable(),
          diffHunk: z.string(),
          comments: z.array(commentSchema),
        })
        .strict(),
    ),
    files: z.array(
      z
        .object({
          path: z.string(),
          status: z.string(),
          additions: z.number().nonnegative(),
          deletions: z.number().nonnegative(),
          patch: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict();

const retentionContract = defineRpcContract({
  gitRetentionEvidence: {
    input: z
      .object({
        repo: repoNameSchema,
        projectId: nonBlankStringSchema,
        candidateBranches: z.array(z.string().min(1)).max(500).optional(),
      })
      .strict(),
    output: gitRetentionResult,
  },
});

const mentionTarget = z.strictObject({
  repo: repoNameSchema,
  number: itemNumberSchema,
  kind: z.enum(["issue", "pr"]),
});

export const githubRpcContract = defineRpcContract({
  mentionDrafts: { input: mentionTarget, output: z.array(mentionGroupSchema) },
  saveMention: {
    input: mentionTarget.extend({
      draftId: z.string().min(1).max(256),
      version: z.number().int().nonnegative(),
      body: z.string().min(1).max(65536),
    }),
    output: z.object({ ok: z.literal(true) }),
  },
  ...draftContract,
  status: {
    input: z.null(),
    output: z
      .object({
        mentionDraftsEnabled: z.boolean().optional(),
        ghOk: z.boolean(),
        ghState: z.enum(["ready", "needs_configuration", "unavailable"]),
        ghError: z.string().nullable(),
        repos: z.array(repoInfoSchema),
        projects: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
        lastSyncedAt: z.string().nullable(),
        warnings: z.array(z.string()),
        botDraftsEnabled: z.boolean().optional(),
        notices: z.array(z.string()),
      })
      .strict(),
  },
  counts: {
    input: z.null(),
    output: z
      .object({
        issues: z.number().int().nonnegative(),
        prs: z.number().int().nonnegative(),
        needsReview: z.number().int().nonnegative().nullable(),
        lastSyncedAt: z.string().nullable(),
        stale: z.boolean(),
      })
      .strict(),
  },
  repositorySettings: {
    input: z.object({ refresh: z.boolean().optional() }).strict(),
    output: z
      .object({
        repos: z.array(
          repoInfoSchema.extend({ excluded: z.boolean(), available: z.boolean() }).strict(),
        ),
        projects: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
        warnings: z.array(z.string()),
      })
      .strict(),
  },
  setRepoExcluded: {
    input: z.object({ repo: repoNameSchema, excluded: z.boolean() }).strict(),
    output: okResultSchema,
  },
  refresh: { input: z.null(), output: syncResultSchema },
  listItems: {
    input: z
      .object({
        kind: z.enum(["issue", "pr"]).optional(),
        repo: repoNameSchema.optional(),
        query: z.string().optional(),
        state: z.enum(["open", "closed"]).optional(),
        mine: z.boolean().optional(),
        includeBody: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ items: z.array(itemSchema) }).strict(),
  },
  viewer: {
    input: z.null(),
    output: z.object({ login: z.string().min(1) }).strict(),
  },
  assignableUsers: {
    input: z.object({ repo: repoNameSchema }).strict(),
    output: z.object({ users: z.array(z.string().min(1)) }).strict(),
  },
  repositoryLabels: {
    input: z.object({ repo: repoNameSchema }).strict(),
    output: z.object({ labels: z.array(z.string().min(1)) }).strict(),
  },
  itemActions: {
    input: itemInputSchema.extend({ kind: z.enum(["issue", "pr"]) }).strict(),
    output: itemActionsSchema,
  },
  setPullState: {
    input: itemInputSchema.extend({ state: z.enum(["open", "closed"]) }).strict(),
    output: okResultSchema,
  },
  mergePull: {
    input: itemInputSchema
      .extend({ method: mergeMethodSchema, headOid: z.string().regex(/^[a-f0-9]{40}$/) })
      .strict(),
    output: okResultSchema,
  },
  setIssueState: {
    input: itemInputSchema.extend({ state: z.enum(["open", "closed"]) }).strict(),
    output: okResultSchema,
  },
  setAssignees: {
    input: itemInputSchema.extend({ assignees: z.array(z.string().min(1)) }).strict(),
    output: z.object({ ok: z.literal(true), assignees: z.array(z.string().min(1)) }).strict(),
  },
  setLabels: {
    input: itemInputSchema.extend({ labels: z.array(z.string()) }).strict(),
    output: z.object({ ok: z.literal(true), labels: z.array(z.string().min(1)) }).strict(),
  },
  getIssue: {
    input: itemInputSchema,
    output: z
      .object({
        issue: z
          .object({
            repo: repoNameSchema,
            number: itemNumberSchema,
            title: z.string(),
            state: z.string(),
            author: z.string(),
            body: z.string(),
            labels: z.array(z.string()),
            assignees: z.array(z.string()),
            url: z.string(),
            updatedAt: z.string(),
            comments: z.array(commentSchema),
          })
          .strict(),
      })
      .strict(),
  },
  reviewContext: { input: reviewedInput, output: contextSchema },
  reviewChanges: {
    input: reviewedInput.extend({ previous: revision }),
    output: z.strictObject({ paths: z.array(z.string()) }),
  },
  submitReview: {
    input: reviewedInput.extend({ login: z.string().min(1), action: decision }),
    output: okResultSchema,
  },
  getPull: {
    input: itemInputSchema.extend({
      cached: z.strictObject({ base: revision, head: revision }).optional(),
    }),
    output: z.object({ pull: pullSchema, filesUnchanged: z.boolean().optional() }).strict(),
  },
  commentPull: {
    input: itemInputSchema.extend({ body: nonBlankStringSchema }).strict(),
    output: okResultSchema,
  },
  threadRepos: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z.object({ repos: z.array(repoNameSchema) }).strict(),
  },
  pullForThread: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z
      .object({
        pull: z
          .object({
            repo: repoNameSchema,
            number: itemNumberSchema,
            environmentId: z.string().nullable(),
          })
          .strict()
          .nullable(),
      })
      .strict(),
  },
  commentIssue: {
    input: itemInputSchema.extend({ body: nonBlankStringSchema }).strict(),
    output: okResultSchema,
  },
  createIssue: {
    input: z
      .object({
        repo: repoNameSchema,
        title: nonBlankStringSchema,
        body: z.string().optional(),
      })
      .strict(),
    output: z.object({ number: itemNumberSchema.nullable(), url: z.string() }).strict(),
  },
  startWork: {
    input: itemInputSchema,
    output: z.object({ threadId: z.string().min(1) }).strict(),
  },
  startReview: {
    input: itemInputSchema.extend({ focus: reviewFocus.optional() }),
    output: z.object({ threadId: z.string().min(1) }).strict(),
  },
  listLinks: {
    input: z.null(),
    output: z.object({ links: z.record(z.string(), z.array(threadLinkSchema)) }).strict(),
  },
  autoSolveClaimStart: {
    input: machineStart,
    output: z.strictObject({ runId: z.string().min(1) }),
  },
  githubLaunch: { input: protectedCommand, output: protectedResult },
  githubLaunchStatus: {
    input: itemInputSchema.extend({ head: z.string().regex(/^[a-f0-9]{40}$/) }),
    output: launchViewSchema.nullable(),
  },
  autoSolveAuthorize: {
    input: githubAutoSolveInvocationSchema,
    output: githubWorkflowAuthorizationSchema,
  },
  autoSolveStart: {
    input: githubAutoSolveInvocationSchema,
    output: githubWorkflowObservationSchema,
  },
  autoSolveInspect: {
    input: githubAutoSolveInvocationSchema,
    output: githubWorkflowObservationSchema,
  },
  autoSolveCancel: {
    input: githubAutoSolveInvocationSchema,
    output: githubWorkflowObservationSchema,
  },
  autoSolveLog: {
    input: githubAutoSolveInvocationSchema.extend({
      cursor: z.number().int().nonnegative(),
      limit: z.number().int().positive(),
    }),
    output: githubWorkflowLogSchema,
  },
  autoSolveCheckNow: {
    input: z.object({ instanceId: z.string().min(1) }).strict(),
    output: z.object({ signaled: z.boolean(), reason: z.string().nullable() }).strict(),
  },
});

type RepoInfo = z.infer<typeof repoInfoSchema>;

const hostDiscoverySchema = z.record(
  z.string(),
  z
    .object({
      repos: z.array(z.object({ repo: repoNameSchema, path: z.string() }).strict()),
      discoveredAt: z.string(),
    })
    .strict(),
);

function discoveredOn(at: string): string {
  return new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

type CachedItem = z.infer<typeof itemSchema>;

type ThreadLink = z.infer<typeof threadLinkSchema>;

const ghLoginSchema = z.object({ login: z.string() });

const ghLabelSchema = z.object({ name: z.string() });

const ghCommentSchema = z.object({
  author: ghLoginSchema.nullish(),
  body: z.string(),
  createdAt: z.string(),
});

const ghListEntrySchema = z.object({
  number: z.number(),
  title: z.string(),
  state: z.string(),
  author: ghLoginSchema.nullish(),
  labels: z.array(ghLabelSchema).optional(),
  assignees: z.array(ghLoginSchema).optional(),
  url: z.string(),
  body: z.string(),
  updatedAt: z.string().optional(),
});

const ghIssueSchema = ghListEntrySchema.extend({ comments: z.array(ghCommentSchema).optional() });

const ghPullSchema = ghIssueSchema.extend({
  isDraft: z.boolean(),
  createdAt: z.string(),
  baseRefName: z.string(),
  headRefName: z.string(),
  headRefOid: z.string().optional(),
  baseRefOid: z.string().optional(),
  additions: z.number(),
  deletions: z.number(),
  changedFiles: z.number().optional(),
  reviewDecision: z.string(),
  mergeStateStatus: z.string(),
  statusCheckRollup: z
    .array(
      z.object({
        conclusion: z.string().nullish(),
        state: z.string().optional(),
        status: z.string().optional(),
        name: z.string().optional(),
        context: z.string().optional(),
        detailsUrl: z.string().optional(),
        targetUrl: z.string().optional(),
      }),
    )
    .nullish(),
  reviews: z
    .array(
      z.object({
        author: ghLoginSchema.nullish(),
        state: z.string(),
        body: z.string(),
        submittedAt: z.string(),
      }),
    )
    .optional(),
  reviewRequests: z
    .array(
      z.object({
        login: z.string().optional(),
        name: z.string().optional(),
        slug: z.string().optional(),
      }),
    )
    .optional(),
});

const ghReviewCommentSchema = z.object({
  id: z.number(),
  in_reply_to_id: z.number().optional(),
  path: z.string(),
  line: z.number().nullable().optional(),
  original_line: z.number().nullable().optional(),
  side: z.enum(["LEFT", "RIGHT"]).nullish(),
  diff_hunk: z.string(),
  body: z.string(),
  created_at: z.string(),
  user: ghLoginSchema.nullish(),
});

const ghPullFileSchema = z.object({
  filename: z.string(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
  patch: z.string().optional(),
});

const cachedRowSchema = z.object({
  repo: z.string(),
  number: z.number(),
  kind: z.enum(["issue", "pr"]),
  title: z.string(),
  state: z.string(),
  author: z.string(),
  labels: z.string(),
  assignees: z.string(),
  url: z.string(),
  body: z.string(),
  updated_at: z.string(),
  pull_review: pullReviewSchema.nullable(),
  pull_merge: z.string().nullable(),
  meta: z.string(),
});

function metaJson(item: ItemMeta): string {
  return JSON.stringify(storedMetaSchema.parse(item));
}

type GhRunner = (args: string[]) => Promise<string>;

const errorMessage = z
  .unknown()
  .transform((error) => (error instanceof Error ? error.message : String(error))).parse;

const REPO_BACKOFF_STEPS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000] as const;

const repoFailureStatusSchema = z
  .object({
    status: z.number().optional(),
    body: z.object({ status: z.number().optional() }).optional(),
  })
  .loose()
  .transform((parsed) => parsed.status ?? parsed.body?.status ?? null);

function syncFailure(cause: unknown) {
  if (cause instanceof AppReadError) return cause;
  const parsed = repoFailureStatusSchema.safeParse(cause);
  const status = parsed.success ? parsed.data : null;
  const message = errorMessage(cause);

  if (status === 429 || /GitHub rate limit reached|HTTP 429/i.test(message))
    return { kind: "throttled", message: "GitHub rate limit reached." } as const;

  if (status === 401 || /GitHub authentication failed|HTTP 401/i.test(message))
    return { kind: "authentication", message: "GitHub authentication failed." } as const;

  if (status === 403 || /not authorized|GitHub denied this action|HTTP 403/i.test(message))
    return { kind: "permission", message: "Check GitHub access to this repository." } as const;

  return { kind: "unknown", message: "Could not read repository data." } as const;
}

/** Computes exponential backoff delay (5m, 15m, 1h, capped at 6h) for failure count. */
function repoBackoffDelayMs(failures: number): number {
  return REPO_BACKOFF_STEPS_MS[
    Math.min(Math.max(0, failures - 1), REPO_BACKOFF_STEPS_MS.length - 1)
  ]!;
}

function needsConfiguration(message: string): Error {
  return Object.assign(new Error(message), {
    name: "NeedsConfigurationError",
  });
}

function isNeedsConfigurationError(error: unknown): error is Error {
  return error instanceof Error && error.name === "NeedsConfigurationError";
}

function ghUnavailable(message: string): Error {
  return Object.assign(new Error(message), { name: "GhUnavailableError" });
}

function isGhUnavailableError(error: unknown): error is Error {
  return error instanceof Error && error.name === "GhUnavailableError";
}

const GH_HOST = "github.com";

export function parseExtraRepos(raw: string) {
  const repos: string[] = [];
  const ignored: string[] = [];

  for (const entry of raw.split(/[\s,]+/)) {
    if (entry === "") continue;

    if (isRepoName(entry)) {
      if (!repos.includes(entry)) repos.push(entry);
    } else if (!ignored.includes(entry)) {
      ignored.push(entry);
    }
  }

  return { repos, ignored };
}

function describeIgnoredExtraRepos(ignored: string[]): string {
  return (
    `ignoring ${ignored.length} extraRepos ${ignored.length === 1 ? "entry" : "entries"} ` +
    `that ${ignored.length === 1 ? "is" : "are"} not "owner/repo": ${ignored.join(", ")}`
  );
}

export function parsePaginatedGhApi(raw: string) {
  const pages = z.array(z.array(z.record(z.string(), z.json()))).parse(JSON.parse(raw));

  return pages.flat();
}

function requireRepoName(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;

  if (!isRepoName(value)) {
    throw new PluginCliError(`Invalid repository "${value}"; expected owner/repo.`, {
      code: "invalid_repository",
    });
  }

  return value;
}

const listNodeSchema = z.object({
  number: itemNumberSchema,
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  author: z.object({ __typename: z.string(), login: z.string() }).nullable(),
  labels: z.object({
    nodes: z.array(z.object({ name: z.string(), color: z.string().optional() })).max(100),
  }),
  assignees: z.object({
    nodes: z.array(z.object({ login: z.string() })).max(100),
  }),
  url: z.string(),
  body: z.string(),
  updatedAt: z.string(),
  createdAt: z.string().optional(),
  closedAt: z.string().nullish(),
  comments: z.object({ totalCount: z.number().int().nonnegative() }).optional(),
});

const pullSizeNodeFields = {
  headRefName: z.string().optional(),
  baseRefName: z.string().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  changedFiles: z.number().int().nonnegative().optional(),
};

const openPullNodeSchema = listNodeSchema.extend({
  state: z.literal("OPEN"),
  isDraft: z.boolean().optional(),
  mergeable: z.enum(["CONFLICTING", "MERGEABLE", "UNKNOWN"]).optional(),
  mergeStateStatus: z.string().optional(),
  reviewDecision: z.enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"]).nullish(),
  ...pullSizeNodeFields,
  commits: z
    .object({
      nodes: z.array(
        z.object({
          commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }),
        }),
      ),
    })
    .optional(),
  reviewRequests: z
    .object({
      nodes: z.array(
        z.object({
          requestedReviewer: z
            .object({ login: z.string().optional(), slug: z.string().optional() })
            .nullable(),
        }),
      ),
    })
    .optional(),
  latestReviews: z
    .object({
      nodes: z.array(
        z.object({ state: z.string(), author: z.object({ login: z.string() }).nullable() }),
      ),
    })
    .optional(),
  closingIssuesReferences: z
    .object({
      nodes: z.array(
        z.object({
          number: itemNumberSchema,
          repository: z.object({ nameWithOwner: repoNameSchema }),
        }),
      ),
    })
    .optional(),
});

const closedPullNodeSchema = listNodeSchema.extend({
  state: z.enum(["CLOSED", "MERGED"]),
  mergedAt: z.string().nullish(),
  ...pullSizeNodeFields,
});

function checkRollup(
  node: z.infer<typeof openPullNodeSchema>,
): z.infer<typeof checkRollupSchema> | undefined {
  const state = node.commits?.nodes.at(-1)?.commit.statusCheckRollup?.state;

  if (state === "SUCCESS") return "success";

  if (state === "FAILURE" || state === "ERROR") return "failure";

  if (state === "PENDING" || state === "EXPECTED") return "pending";

  return undefined;
}

const REVIEW_STATES = new Map<string, z.infer<typeof reviewerSchema>["state"]>(
  Object.entries({
    APPROVED: "approved",
    CHANGES_REQUESTED: "changes-requested",
    COMMENTED: "commented",
  }),
);

function pullReviewers(node: z.infer<typeof openPullNodeSchema>): z.infer<typeof reviewerSchema>[] {
  const reviewers = new Map<string, z.infer<typeof reviewerSchema>>();

  for (const review of node.latestReviews?.nodes ?? []) {
    const state = REVIEW_STATES.get(review.state);

    if (review.author !== null && state !== undefined) {
      reviewers.set(review.author.login, { login: review.author.login, state });
    }
  }

  for (const request of node.reviewRequests?.nodes ?? []) {
    const login = request.requestedReviewer?.login ?? request.requestedReviewer?.slug;

    if (login !== undefined && login.length > 0) {
      reviewers.set(login, { login, state: "requested" });
    }
  }

  return [...reviewers.values()];
}

function listMeta(entry: z.infer<typeof listNodeSchema>): ItemMeta {
  const meta: ItemMeta = {};

  if (entry.createdAt !== undefined) meta.createdAt = entry.createdAt;

  if (entry.closedAt !== undefined && entry.closedAt !== null) meta.closedAt = entry.closedAt;

  if (entry.comments !== undefined) meta.comments = entry.comments.totalCount;

  const colors: Record<string, string> = {};

  for (const label of entry.labels.nodes) {
    if (label.color !== undefined && /^[0-9a-fA-F]{6}$/.test(label.color)) {
      colors[label.name] = label.color;
    }
  }

  if (Object.keys(colors).length > 0) meta.labelColors = colors;

  return meta;
}

function pullSizeMeta(entry: {
  headRefName?: string;
  baseRefName?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
}): ItemMeta {
  const meta: ItemMeta = {};

  if (entry.headRefName !== undefined) meta.headRef = entry.headRefName;

  if (entry.baseRefName !== undefined) meta.baseRef = entry.baseRefName;

  if (entry.additions !== undefined) meta.additions = entry.additions;

  if (entry.deletions !== undefined) meta.deletions = entry.deletions;

  if (entry.changedFiles !== undefined) meta.changedFiles = entry.changedFiles;

  return meta;
}

function openPullMeta(entry: z.infer<typeof openPullNodeSchema>): ItemMeta {
  const meta: ItemMeta = pullSizeMeta(entry);
  const checks = checkRollup(entry);

  if (checks !== undefined) meta.checks = checks;

  if (entry.latestReviews !== undefined || entry.reviewRequests !== undefined) {
    meta.reviewers = pullReviewers(entry);
  }

  if (entry.closingIssuesReferences !== undefined) {
    meta.linkedIssues = entry.closingIssuesReferences.nodes.map((issue) => ({
      repo: issue.repository.nameWithOwner,
      number: issue.number,
    }));
  }

  return meta;
}

function closedPullMeta(entry: z.infer<typeof closedPullNodeSchema>): ItemMeta {
  const meta: ItemMeta = pullSizeMeta(entry);

  if (entry.mergedAt !== undefined && entry.mergedAt !== null) meta.mergedAt = entry.mergedAt;

  return meta;
}

function pullReview(
  node: z.infer<typeof openPullNodeSchema>,
): z.infer<typeof pullReviewSchema> | undefined {
  if (node.isDraft === true) return "draft";

  if (node.mergeable === "CONFLICTING") return "conflicts";

  if (node.reviewDecision === "CHANGES_REQUESTED") return "changes-requested";

  if (node.reviewDecision === "REVIEW_REQUIRED") return "review-required";

  if (node.reviewDecision === "APPROVED") return "approved";

  if (node.isDraft === false) return "open";

  return undefined;
}

const repoPermissionSchema = z.enum(["ADMIN", "MAINTAIN", "WRITE", "TRIAGE", "READ"]).nullable();

function canWrite(permission: z.infer<typeof repoPermissionSchema>): boolean {
  return permission === "ADMIN" || permission === "MAINTAIN" || permission === "WRITE";
}

function isVisibleItem(
  item: Pick<CachedItem, "kind" | "author">,
  viewer: string,
  writable: boolean,
): boolean {
  if (item.author.toLowerCase() === viewer.toLowerCase()) return true;

  return item.kind === "pr" && writable && /^app\/./.test(item.author);
}

const repositoryListsSchema = z.object({
  data: z.object({
    repository: z.object({
      nameWithOwner: repoNameSchema,
      hasIssuesEnabled: z.boolean(),
      viewerPermission: repoPermissionSchema,
      openIssues: z.object({
        nodes: z.array(listNodeSchema.extend({ state: z.literal("OPEN") })).max(ISSUE_PAGE),
      }),
      closedIssues: z.object({
        nodes: z
          .array(listNodeSchema.extend({ state: z.literal("CLOSED") }))
          .max(CLOSED_ISSUE_PAGE),
      }),
      openPrs: z.object({
        nodes: z.array(openPullNodeSchema).max(PR_PAGE),
      }),
      closedPrs: z.object({
        nodes: z.array(closedPullNodeSchema).max(CLOSED_PR_PAGE),
      }),
    }),
  }),
  errors: z.array(z.unknown()).max(0).optional(),
});

const listFields = `
  number title state author { __typename login }
  labels(first: 100) { nodes { name color } }
  assignees(first: 100) { nodes { login } }
  url body updatedAt createdAt closedAt comments { totalCount }
`;

const repositoryNameQuery = `query RepositoryName($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { nameWithOwner }
}`;

const repositoryNameSchema = z.object({
  data: z.object({
    repository: z.object({ nameWithOwner: repoNameSchema }).nullable(),
  }),
});

const mergeStatesSchema = z.object({
  data: z.object({
    repository: z.record(
      z.string(),
      z
        .object({
          mergeStateStatus: z.string(),
          mergeable: z.enum(["CONFLICTING", "MERGEABLE", "UNKNOWN"]),
        })
        .nullable(),
    ),
  }),
});

const pullSizeFields = "headRefName baseRefName additions deletions changedFiles";

const openPullFields = `isDraft mergeable mergeStateStatus reviewDecision ${pullSizeFields}
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewRequests(first: 10) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug } } } }
  latestReviews(first: 10) { nodes { state author { login } } }
  closingIssuesReferences(first: 5) { nodes { number repository { nameWithOwner } } }`;

function repositoryListsQuery(company: boolean, basic: boolean) {
  const viewerVariable = company ? "" : ", $viewer: String!";
  const issueFilter = company ? "" : "filterBy: {createdBy: $viewer}, ";

  return `query RepositoryLists($owner: String!, $name: String!${viewerVariable}) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    hasIssuesEnabled
    viewerPermission
    openIssues: issues(first: ${ISSUE_PAGE}, states: [OPEN], ${issueFilter}orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} }
    }
    closedIssues: issues(first: ${CLOSED_ISSUE_PAGE}, states: [CLOSED], ${issueFilter}orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} }
    }
    openPrs: pullRequests(first: ${PR_PAGE}, states: [OPEN], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} ${basic ? "isDraft" : openPullFields} }
    }
    closedPrs: pullRequests(first: ${CLOSED_PR_PAGE}, states: [CLOSED, MERGED], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} mergedAt ${basic ? "" : pullSizeFields} }
    }
  }
}`;
}

async function fetchRepoItems(
  gh: GhRunner,
  repo: string,
  viewer: string,
  company = false,
): Promise<{ repo: string; items: CachedItem[]; basic: boolean }> {
  const [owner, name] = repoNameSchema.parse(repo).split("/");

  const read = (basic: boolean) =>
    gh([
      "api",
      "graphql",
      "--hostname",
      GH_HOST,
      "-f",
      `query=${repositoryListsQuery(company, basic)}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      ...(company ? [] : ["-f", `viewer=${viewer}`]),
    ]);

  let basic = false;

  const raw = await read(false).catch((cause: unknown) => {
    // A denied PR field can invalidate an otherwise readable list. Retry once
    // under the same App scope, without inferring checks or merge readiness.
    if (!company || !(cause instanceof AppReadError && cause.fieldDenied)) throw cause;
    basic = true;

    return read(true);
  });

  const {
    data: { repository },
  } = repositoryListsSchema.parse(JSON.parse(raw));

  const writable = canWrite(repository.viewerPermission);

  const toItem = (entry: z.infer<typeof listNodeSchema>, kind: "issue" | "pr"): CachedItem => ({
    repo: repository.nameWithOwner,
    number: entry.number,
    kind,
    title: entry.title,
    state: entry.state,
    author:
      entry.author === null
        ? "app/"
        : entry.author.__typename === "Bot"
          ? `app/${entry.author.login}`
          : entry.author.login,
    labels: entry.labels.nodes.map((label) => label.name),
    assignees: entry.assignees.nodes.map((user) => user.login),
    url: entry.url,
    body: entry.body,
    updatedAt: entry.updatedAt,
    ...listMeta(entry),
  });

  return {
    repo: repository.nameWithOwner,
    basic,
    items: [
      ...(repository.hasIssuesEnabled
        ? [
            ...repository.openIssues.nodes.map((entry) => toItem(entry, "issue")),
            ...repository.closedIssues.nodes.map((entry) => toItem(entry, "issue")),
          ]
        : []),
      ...repository.openPrs.nodes.map((entry) => ({
        ...toItem(entry, "pr"),
        ...openPullMeta(entry),
        pullReview: pullReview(entry),
        pullMerge: entry.mergeStateStatus,
      })),
      ...repository.closedPrs.nodes.map((entry) => ({
        ...toItem(entry, "pr"),
        ...closedPullMeta(entry),
      })),
    ].filter((item) => company || isVisibleItem(item, viewer, writable)),
  };
}

export default async function plugin(api: PluginApi) {
  const provider = githubAppProvider(api.server);
  const githubApp = new GitHubAppAccess(provider);
  const savedExclusions = await api.storage.kv.get<string[]>("repo-exclusions");

  let exclusions =
    savedExclusions === undefined ? [] : z.array(repoNameSchema).parse(savedExclusions);

  const settings = api.settings.define({
    connection: {
      type: "string",
      label: "GitHub connection",
      description:
        "Automatic prefers the workspace app; personal access requires server permission.",
      default: "auto",
      experimental_schema: z.enum(["auto", "app", "personal"]),
    },
    extraRepos: {
      type: "string",
      label: "Extra repositories",
      description:
        'Comma-separated "owner/repo" list to track in addition to repos discovered from Omnyo projects.',
      experimental_schema: z.string().superRefine((value, context) => {
        const { ignored } = parseExtraRepos(value);

        if (ignored.length > 0) {
          context.addIssue({
            code: "custom",
            message: `Use "owner/repo" for every entry. Invalid: ${ignored.join(", ")}`,
          });
        }
      }),
      default: "",
    },
    defaultProject: {
      type: "project",
      label: "Default Omnyo project",
      description: "Where agent threads spawn for repos that are not attached to an Omnyo project.",
    },
  });

  async function selectedConnection(
    knownStatus?: Awaited<ReturnType<GitHubAppAccess["status"]>>,
  ): Promise<"app" | "personal"> {
    const selector = (await settings.get()).connection;
    const status = knownStatus ?? (await githubApp.status());

    if (selector === "personal") {
      if (!status.personalFallbackAllowed)
        throw new Error("Personal GitHub access is not authorized");

      return "personal";
    }

    if (status.connected) return "app";

    if (selector === "auto" && status.personalFallbackAllowed) return "personal";

    throw new Error("Connect the workspace GitHub App");
  }

  const lifetime = new AbortController();
  api.onDispose(() => lifetime.abort());

  function combineSignals(signal?: AbortSignal): AbortSignal {
    return signal === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, signal]);
  }

  function raceWithAbort<Value>(promise: Promise<Value>, signal?: AbortSignal): Promise<Value> {
    if (signal === undefined) return promise;

    if (signal.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
    }

    return new Promise<Value>((resolve, reject) => {
      const onAbort = () => {
        reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
      };

      signal.addEventListener("abort", onAbort, { once: true });

      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  const discovery = api.hosts.experimental_client({
    contract: discoveryContract,
    experimental_signals: draftSignals,
  });

  type GhAuthState =
    | { kind: "checking" }
    | { kind: "ready" }
    | { kind: "needs_configuration"; error: string }
    | { kind: "unavailable"; error: string };

  type GhAuthProjection = {
    ghOk: boolean;
    ghState: "ready" | "needs_configuration" | "unavailable";
    ghError: string | null;
  };

  let ghAuthState: GhAuthState = { kind: "checking" };

  function projectGhAuth(state: GhAuthState): GhAuthProjection {
    switch (state.kind) {
      case "checking":
        return { ghOk: false, ghState: "unavailable", ghError: "checking gh…" };
      case "ready":
        return { ghOk: true, ghState: "ready", ghError: null };
      case "needs_configuration":
        return { ghOk: false, ghState: "needs_configuration", ghError: state.error };
      case "unavailable":
        return { ghOk: false, ghState: "unavailable", ghError: state.error };
      default:
        return assertNever(state);
    }
  }

  const ghMachineUnavailable =
    "The machine running Omnyo is not connected, so GitHub CLI cannot run.";

  let ghHost: Promise<string> | null = null;

  function ghHostId(): Promise<string> {
    if (ghHost === null) {
      const lookup = api.sdk.system.config().then(({ primaryHostId }) => {
        if (primaryHostId === null) throw ghUnavailable(ghMachineUnavailable);

        return primaryHostId;
      });

      ghHost = lookup;
      lookup.catch(() => {
        if (ghHost === lookup) ghHost = null;
      });
    }

    return ghHost;
  }

  async function gh(
    args: string[],
    timeoutMs = 30_000,
    signal?: AbortSignal,
    expectedConnection?: "personal" | "app",
  ): Promise<string> {
    if (githubApp) {
      const status = await githubApp.status();

      const connection = await selectedConnection(status);

      if (expectedConnection && expectedConnection !== connection)
        throw new Error("GitHub connection changed during sync");

      if (connection === "app") {
        if (!status.connected) throw new Error("GitHub App is not connected");

        return githubApp.readGh(args, "workspace-github-read", signal);
      }

      if (!status.personalFallbackAllowed)
        throw new Error("Personal GitHub access is not authorized");
    }

    return personalGh(args, timeoutMs, signal);
  }

  async function personalGh(
    args: string[],
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<string> {
    const callSignal = combineSignals(signal);
    callSignal.throwIfAborted();
    const lookup = ghHostId();
    const hostId = await raceWithAbort(lookup, callSignal);

    try {
      const result = await discovery.call(
        "gh",
        { args, timeoutMs },
        { hostId, timeoutMs: timeoutMs + 10_000, signal: callSignal },
      );

      return result.stdout;
    } catch (error) {
      if (!callSignal.aborted && ghHost === lookup) ghHost = null;
      throw error;
    }
  }

  async function probeAuth(signal?: AbortSignal): Promise<void> {
    if (githubApp) {
      const selector = (await settings.get()).connection;
      const status = await githubApp.status();

      if (selector === "personal") {
        if (!status.personalFallbackAllowed) {
          const error = "Personal GitHub access is not authorized";
          ghAuthState = { kind: "needs_configuration", error };
          throw needsConfiguration(error);
        }
      } else if (status.connected) {
        ghAuthState = { kind: "ready" };

        return;
      } else if (!(selector === "auto" && status.personalFallbackAllowed)) {
        const error = "Connect the workspace GitHub App";
        ghAuthState = { kind: "needs_configuration", error };
        throw needsConfiguration(error);
      }
    }

    const callSignal = combineSignals(signal);
    callSignal.throwIfAborted();
    const lookup = ghHostId();

    const status = await raceWithAbort(lookup, callSignal)
      .then((hostId) =>
        discovery.call("authStatus", null, { hostId, timeoutMs: 30_000, signal: callSignal }),
      )
      .catch(() => {
        callSignal.throwIfAborted();

        if (ghHost === lookup) ghHost = null;
        ghAuthState = { kind: "unavailable", error: ghMachineUnavailable };
        throw ghUnavailable(ghMachineUnavailable);
      });

    switch (status.state) {
      case "ready":
        ghAuthState = { kind: "ready" };

        return;
      case "needs_configuration": {
        const error = status.error ?? "GitHub authentication is unavailable.";
        ghAuthState = { kind: "needs_configuration", error };
        throw needsConfiguration(error);
      }

      case "unavailable": {
        const error = status.error ?? "GitHub is unavailable.";
        ghAuthState = { kind: "unavailable", error };
        throw ghUnavailable(error);
      }

      default:
        return assertNever(status.state);
    }
  }

  let authProbe: Promise<void> | null = null;

  function checkAuth(signal?: AbortSignal): Promise<void> {
    if (authProbe === null) {
      authProbe = probeAuth(signal).finally(() => {
        authProbe = null;
      });
    }

    return raceWithAbort(authProbe, signal);
  }

  type CatalogSnapshot = {
    repos: RepoInfo[];
    repoLocations: GithubRepoLocation[];
    projectRepos: Map<string, string[]>;
    verifiedRepos: Set<string>;
    projects: { id: string; name: string }[];
    warnings: string[];
    notices: string[];
    ignoredExtraRepos: string[];
  };

  const emptyCatalog: CatalogSnapshot = {
    repos: [],
    repoLocations: [],
    projectRepos: new Map(),
    verifiedRepos: new Set(),
    projects: [],
    warnings: [],
    notices: [],
    ignoredExtraRepos: [],
  };

  type RepoCatalogState =
    | { kind: "empty" }
    | {
        kind: "discovering";
        generation: number;
        promise: Promise<CatalogSnapshot>;
        stale: boolean;
        last: CatalogSnapshot | null;
      }
    | { kind: "ready"; snapshot: CatalogSnapshot };

  let syncWarnings: string[] = [];
  let lastIgnoredExtraReposKey: string | null = null;
  let catalogGeneration = 0;
  let repoCatalog: RepoCatalogState = { kind: "empty" };
  let lastCatalog: CatalogSnapshot = emptyCatalog;
  let hasCatalogSnapshot = false;

  const savedAliases = z
    .array(z.tuple([repoNameSchema, repoNameSchema]))
    .parse((await api.storage.kv.get<[string, string][]>("repo-aliases")) ?? []);

  const repoAliases = new Map(savedAliases);
  const canonicalRepo = (repo: string) => repoAliases.get(repo.toLowerCase()) ?? repo;

  function currentCatalogSnapshot(): CatalogSnapshot {
    switch (repoCatalog.kind) {
      case "ready":
        return repoCatalog.snapshot;
      case "discovering":
        return repoCatalog.last ?? lastCatalog;
      case "empty":
        return lastCatalog;
      default:
        return assertNever(repoCatalog);
    }
  }

  function invalidateRepoCatalog(): void {
    catalogGeneration += 1;

    switch (repoCatalog.kind) {
      case "empty":
        return;
      case "ready":
        lastCatalog = repoCatalog.snapshot;
        repoCatalog = { kind: "empty" };

        return;
      case "discovering":
        repoCatalog = { ...repoCatalog, stale: true };

        return;
      default:
        return assertNever(repoCatalog);
    }
  }

  function isExcludedRepo(repo: string): boolean {
    const name = canonicalRepo(repo).toLowerCase();

    return exclusions.some((excluded) => canonicalRepo(excluded).toLowerCase() === name);
  }

  async function rememberRepoAlias(origin: string, canonical: string): Promise<void> {
    repoAliases.set(origin.toLowerCase(), canonical);
    await api.storage.kv.set("repo-aliases", [...repoAliases]);
  }

  type RepoFailureBackoff = {
    failures: number;
    retryAfter: number;
    lastError: string;
  };

  const repoFailureBackoff = new Map<string, RepoFailureBackoff>();
  let lastConnectionSnapshot: string | null = null;

  function isRepoInBackoff(repo: string, now = Date.now()): boolean {
    const entry = repoFailureBackoff.get(canonicalRepo(repo).toLowerCase());

    return entry !== undefined && now < entry.retryAfter;
  }

  function clearRepoBackoff(repo: string, canonical?: string): void {
    repoFailureBackoff.delete(canonicalRepo(repo).toLowerCase());
    repoFailureBackoff.delete(repo.toLowerCase());

    if (canonical !== undefined) repoFailureBackoff.delete(canonical.toLowerCase());
  }

  async function syncConnectionContext(needCompany: boolean): Promise<{ company: boolean }> {
    const selector = (await settings.get()).connection;
    const status = githubApp ? await githubApp.status() : null;

    const snapshot = JSON.stringify({
      selector,
      connected: status?.connected ?? null,
      appSlug: status?.appSlug ?? null,
      personalFallbackAllowed: status?.personalFallbackAllowed ?? null,
      repositories: status ? [...status.repositories].map((r) => r.toLowerCase()).sort() : [],
    });

    if (lastConnectionSnapshot !== null && lastConnectionSnapshot !== snapshot) {
      repoFailureBackoff.clear();
    }

    lastConnectionSnapshot = snapshot;

    if (!needCompany || !githubApp || status === null) return { company: false };

    return {
      company: (await selectedConnection(status)) === "app" && status.connected,
    };
  }

  settings.onChange((next, previous) => {
    if (next.connection !== previous.connection) {
      repoFailureBackoff.clear();
      lastConnectionSnapshot = null;
      viewerCache = null;
    }

    if (next.extraRepos === previous.extraRepos) return;
    invalidateRepoCatalog();
    api.realtime.publish("data-changed", {});
  });

  async function collectRepos(signal?: AbortSignal): Promise<CatalogSnapshot> {
    const callSignal = combineSignals(signal);
    callSignal.throwIfAborted();
    const byRepo = new Map<string, RepoInfo>();
    const locationsByRepo = new Map<string, GithubRepoLocation>();
    const projectRepos = new Map<string, string[]>();
    const verifiedRepos = new Set<string>();
    const warnings: string[] = [];
    const notices: string[] = [];

    const [projects, hosts, savedDiscovery] = await raceWithAbort(
      Promise.all([
        api.sdk.projects.list(),
        api.sdk.hosts.list(),
        api.storage.kv.get("host-discovery"),
      ]),
      callSignal,
    );

    const lastDiscovery = hostDiscoverySchema.parse(savedDiscovery ?? {});
    const hostById = new Map(hosts.map((host) => [host.id, host]));
    const projectList = projects.map(({ id, name }) => ({ id, name }));
    const sources = new Map<string, { path: string; projectId: string }[]>();

    for (const project of projects) {
      for (const source of project.sources ?? []) {
        if (source.type !== "local_path") continue;
        const group = sources.get(source.hostId) ?? [];
        group.push({ path: source.path, projectId: project.id });
        sources.set(source.hostId, group);
      }
    }

    async function discoverHost(
      hostId: string,
      roots: { path: string }[],
    ): Promise<{ found: { repo: string; path: string }[]; warnings: string[]; notice?: string }> {
      callSignal.throwIfAborted();
      const host = hostById.get(hostId);
      const name = host?.name ?? hostId;
      const previous = lastDiscovery[hostId];

      if (host?.status === "disconnected") {
        if (previous === undefined)
          return {
            found: [],
            warnings: [`${name} is offline. Its repositories appear once it reconnects.`],
          };

        return {
          found: previous.repos,
          warnings: [],
          notice: `${name} is offline. Showing its repositories found on ${discoveredOn(previous.discoveredAt)}.`,
        };
      }

      try {
        const discovered = await discovery.call(
          "discover",
          { roots: roots.map((source) => source.path) },
          { hostId, signal: callSignal },
        );

        lastDiscovery[hostId] = {
          repos: discovered.repos,
          discoveredAt: new Date().toISOString(),
        };

        return { found: discovered.repos, warnings: discovered.problems };
      } catch {
        callSignal.throwIfAborted();

        return {
          found: previous?.repos ?? [],
          warnings: [
            previous === undefined
              ? `Could not discover repositories on ${name}. Check its Omnyo connection.`
              : `Could not discover repositories on ${name}. Showing its repositories found on ${discoveredOn(previous.discoveredAt)}.`,
          ],
        };
      }
    }

    const groups = [...sources].map(([hostId, roots]) => {
      roots.sort((a, b) => b.path.length - a.path.length);

      return {
        hostId,
        hostStatus: hostById.get(hostId)?.status ?? "unknown",
        roots,
        discovered: discoverHost(hostId, roots),
      };
    });

    const results = await Promise.all(groups.map(({ discovered }) => discovered));

    for (const [index, { hostId, hostStatus, roots }] of groups.entries()) {
      const result = results[index];

      warnings.push(...result.warnings);

      if (result.notice !== undefined) notices.push(result.notice);

      for (const entry of result.found) {
        const owner = roots.find(
          (source) =>
            entry.path === source.path ||
            entry.path.startsWith(source.path + "/") ||
            entry.path.startsWith(source.path + "\\"),
        );

        const repo = canonicalRepo(entry.repo);

        if (owner !== undefined) {
          if (!byRepo.has(repo.toLowerCase())) {
            byRepo.set(repo.toLowerCase(), { repo, projectId: owner.projectId });
          }

          const prevLoc = locationsByRepo.get(repo.toLowerCase());
          const connected = hostStatus !== "disconnected";

          if (!prevLoc || (prevLoc.hostStatus === "disconnected" && connected)) {
            locationsByRepo.set(repo.toLowerCase(), {
              repo,
              projectId: owner.projectId,
              hostId,
              path: entry.path,
              hostStatus,
            });
          }

          for (const source of roots) {
            if (source.path !== owner.path) continue;

            if (
              result.notice === undefined &&
              result.warnings.length === 0 &&
              hostStatus !== "disconnected"
            )
              verifiedRepos.add(JSON.stringify([source.projectId, hostId, repo.toLowerCase()]));
            const ownRepos = projectRepos.get(source.projectId) ?? [];

            if (!ownRepos.includes(repo)) {
              projectRepos.set(source.projectId, [...ownRepos, repo]);
            }
          }
        }
      }
    }

    await api.storage.kv.set("host-discovery", lastDiscovery);

    const { extraRepos } = await settings.get();
    const parsed = parseExtraRepos(extraRepos);

    for (const raw of parsed.repos) {
      const repo = canonicalRepo(raw);

      if (!byRepo.has(repo.toLowerCase())) {
        byRepo.set(repo.toLowerCase(), { repo, projectId: null });
      }

      if (!locationsByRepo.has(repo.toLowerCase())) {
        locationsByRepo.set(repo.toLowerCase(), {
          repo,
          projectId: null,
          hostId: null,
          path: null,
        });
      }
    }

    const ignoredKey = parsed.ignored.join(",");

    if (ignoredKey !== lastIgnoredExtraReposKey) {
      lastIgnoredExtraReposKey = ignoredKey;

      if (parsed.ignored.length > 0) {
        api.log.warn(describeIgnoredExtraRepos(parsed.ignored));
      }
    }

    const repos = [...byRepo.values()];

    return {
      repos,
      repoLocations: [...locationsByRepo.values()],
      projectRepos,
      verifiedRepos,
      projects: projectList,
      warnings,
      notices,
      ignoredExtraRepos: parsed.ignored,
    };
  }

  function discoverCatalogSnapshot(force = false, signal?: AbortSignal): Promise<CatalogSnapshot> {
    const callSignal = combineSignals(signal);

    if (callSignal.aborted) {
      return Promise.reject(
        callSignal.reason instanceof Error ? callSignal.reason : new Error("Aborted"),
      );
    }

    switch (repoCatalog.kind) {
      case "ready":
        if (!force) return Promise.resolve(repoCatalog.snapshot);
        lastCatalog = repoCatalog.snapshot;
        break;
      case "discovering":
        if (force && !repoCatalog.stale) {
          repoCatalog = { ...repoCatalog, stale: true };
        }

        if (!repoCatalog.stale) return raceWithAbort(repoCatalog.promise, callSignal);

        return raceWithAbort(
          repoCatalog.promise.then(
            () => discoverCatalogSnapshot(false, callSignal),
            () => discoverCatalogSnapshot(false, callSignal),
          ),
          callSignal,
        );
      case "empty":
        break;
      default:
        return assertNever(repoCatalog);
    }

    const generation = ++catalogGeneration;
    const previous = currentCatalogSnapshot();

    const promise = collectRepos(callSignal).then(
      (snapshot) => {
        if (
          repoCatalog.kind === "discovering" &&
          repoCatalog.generation === generation &&
          !repoCatalog.stale
        ) {
          lastCatalog = snapshot;
          hasCatalogSnapshot = true;
          repoCatalog = { kind: "ready", snapshot };
        } else if (repoCatalog.kind === "discovering" && repoCatalog.generation === generation) {
          repoCatalog = { kind: "empty" };
        }

        return snapshot;
      },
      (error) => {
        if (repoCatalog.kind === "discovering" && repoCatalog.generation === generation) {
          repoCatalog = { kind: "empty" };
        }

        throw error;
      },
    );

    repoCatalog = {
      kind: "discovering",
      generation,
      promise,
      stale: false,
      last: previous,
    };

    return raceWithAbort(promise, callSignal);
  }

  async function discoverRepos(force = false): Promise<RepoInfo[]> {
    return (await discoverCatalogSnapshot(force)).repos.filter(({ repo }) => !isExcludedRepo(repo));
  }

  async function getRepositorySettings(refresh = false) {
    const catalog = await discoverCatalogSnapshot(refresh);

    const repos = new Map(
      catalog.repos.map((entry) => [
        entry.repo.toLowerCase(),
        {
          ...entry,
          excluded: isExcludedRepo(entry.repo),
          available: true,
        },
      ]),
    );

    for (const excluded of exclusions) {
      const repo = canonicalRepo(excluded);

      if (!repos.has(repo.toLowerCase())) {
        repos.set(repo.toLowerCase(), { repo, projectId: null, excluded: true, available: false });
      }
    }

    return {
      repos: [...repos.values()].sort((a, b) => a.repo.localeCompare(b.repo)),
      projects: catalog.projects,
      warnings: catalog.warnings,
    };
  }

  let exclusionWrite = Promise.resolve();

  async function setRepoExcluded(repo: string, excluded: boolean): Promise<void> {
    const update = async () => {
      const next = new Map(
        exclusions.map((entry) => {
          const canonical = canonicalRepo(entry);

          return [canonical.toLowerCase(), canonical];
        }),
      );

      const canonical = canonicalRepo(repo);

      if (excluded) next.set(canonical.toLowerCase(), canonical);
      else next.delete(canonical.toLowerCase());

      const saved = [...next.values()];
      await api.storage.kv.set("repo-exclusions", saved);
      exclusions = saved;
      api.realtime.publish("data-changed", {});
    };

    const write = exclusionWrite.then(update, update);
    exclusionWrite = write;
    await write;
  }

  const db = api.storage.database();
  api.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS items (
       repo TEXT NOT NULL,
       number INTEGER NOT NULL,
       kind TEXT NOT NULL,
       title TEXT NOT NULL,
       state TEXT NOT NULL,
       author TEXT NOT NULL,
       labels TEXT NOT NULL,
       url TEXT NOT NULL,
       body TEXT NOT NULL,
       updated_at TEXT NOT NULL,
       PRIMARY KEY (repo, kind, number)
     )`,
    `ALTER TABLE items ADD COLUMN assignees TEXT NOT NULL DEFAULT '[]'`,
    `DELETE FROM items`,
    `ALTER TABLE items ADD COLUMN pull_review TEXT`,
    `ALTER TABLE items ADD COLUMN pull_merge TEXT`,
    `ALTER TABLE items ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'`,
    `CREATE INDEX IF NOT EXISTS items_kind_state_updated_number ON items (kind, state, updated_at, number)`,
    `CREATE TABLE IF NOT EXISTS github_auto_steps (
       attempt_id TEXT PRIMARY KEY,
       instance_id TEXT NOT NULL,
       operation TEXT NOT NULL,
       status TEXT NOT NULL,
       payload TEXT NOT NULL,
       log TEXT NOT NULL,
       updated_at TEXT NOT NULL
     )`,
    `CREATE TABLE IF NOT EXISTS github_auto_attempts (
       id TEXT PRIMARY KEY,
       instance_id TEXT NOT NULL,
       project_id TEXT NOT NULL,
       repo TEXT NOT NULL,
       event_key TEXT NOT NULL,
       day TEXT NOT NULL,
       state TEXT NOT NULL,
       payload TEXT NOT NULL,
       created_at TEXT NOT NULL,
       updated_at TEXT NOT NULL
     )`,
    `CREATE INDEX IF NOT EXISTS github_auto_attempts_instance_day ON github_auto_attempts (instance_id, day)`,
    `CREATE INDEX IF NOT EXISTS github_auto_attempts_event_key_state ON github_auto_attempts (event_key, state)`,
    watchMigration,
    ...launchMigrations,
    followMigration,
    ...mentionMigrations,
    ...draftMigrations,
  ]);

  const directory = api.experimental_botSources;

  const watches = createPrWatches({
    db,
    access: watchAccess(directory),
    signal: lifetime.signal,
    changed: (principal) =>
      api.realtime.publish("private-checks-changed", {}, { userIds: [principal] }),
    connect: githubWatchConnection({
      app: githubApp,
      mode: selectedConnection,
      primary: async () => (await api.sdk.system.config()).primaryHostId,
      personal: async (hostId, args, signal) =>
        (
          await discovery.call(
            "gh",
            { args, timeoutMs: 30_000 },
            { hostId, signal, timeoutMs: 40_000 },
          )
        ).stdout,
      async attached(projectId, repo, hostId, signal) {
        if (!isRepoName(repo) || isExcludedRepo(repo)) return false;
        const catalog = await discoverCatalogSnapshot(false, signal);

        return catalog.verifiedRepos.has(JSON.stringify([projectId, hostId, repo.toLowerCase()]));
      },
      retryAt: (repo) => repoFailureBackoff.get(canonicalRepo(repo).toLowerCase())?.retryAfter,
    }),
  });

  // Core supplies the in-process issuer only to the trusted builtin.
  if (directory?.githubWatch) {
    directory.register(watches.adapter);
    directory.registerWorkFindings?.(watches.publication);
    api.experimental_investigations?.registerIssuer(watches.investigations);
  }

  api.rpc.register(
    watchContract,
    {
      async privateInvestigation(input, context) {
        if (!api.experimental_investigations)
          return {
            kind: "held" as const,
            reason: "Private investigations are unavailable.",
            recovery: "Check Automations and the installed GitHub plugin.",
          };

        return api.experimental_investigations.review(input, context);
      },
      privateChecks(input, context) {
        repoNameSchema.parse(input.repo);

        return watches.privateChecks(input, context);
      },
    },
    { experimental_discoverable: false },
  );

  const createAutoSolve = (scopedApi: PluginApi) =>
    new GithubAutoSolve({
      githubApp,
      connectionMode: selectedConnection,
      api: scopedApi,
      verifyAttempts: watches.verifyAttempts,
      db,
      gh: personalGh,
      discoveryHost: discovery,
      getPrimaryHostId: () => ghHostId(),
      getRepoLocations: async () =>
        (await discoverCatalogSnapshot(false)).repoLocations.filter(
          ({ repo }) => !isExcludedRepo(repo),
        ),
      isExcludedRepo,
    });

  const autoSolve = createAutoSolve(api);
  api.rpc.register(
    followContract,
    {
      async reviewFollowUp(input, context) {
        repoNameSchema.parse(input.repo);
        const { user, workspaceId } = reviewPrincipal(context, Date.now());

        const prepared = await watches.prepareReview(
          user,
          workspaceId,
          input.repo,
          input.number,
          context.experimental_signal,
        );

        const investigation = api.experimental_investigations;

        const owner = withReviewWorkers(
          prepared,
          watches,
          investigation,
          autoSolve.launches,
          context,
          [user, input.repo, input.number, workspaceId],
        );

        const follow = bindReviewWatch(
          {
            ...owner,
            current(...args) {
              return owner.current(...args).map((snapshot) => {
                const { watchId, head, merge, grantId } = snapshot;
                const linked = investigation?.reviewWork?.(watchId, head, context);

                if (linked) {
                  const { blockers, ...work } = linked;

                  return {
                    ...snapshot,
                    work,
                    obligations: blockers.map((blocker, i) => ({
                      id: "work-" + i,
                      revision: work.at,
                      ...blocker,
                    })),
                  };
                }

                if (!merge || !grantId || snapshot.state !== "merged") return snapshot;

                const deployment = investigation?.reviewDeployment?.(
                  {
                    watchId,
                    epoch: snapshot.watchEpoch,
                    head,
                    prNodeId: snapshot.prNodeId,
                    mergeCommitSha: merge.sha,
                    mergedAt: merge.at,
                    issuerRevision: snapshot.issuerRevision,
                    grantId,
                    current: () => prepared.current(...args).includes(snapshot),
                  },
                  context,
                );

                return deployment ? { ...snapshot, ...deployment } : snapshot;
              });
            },
          },
          watches,
        );

        return createReviewFollowUp(db, follow)(input, context);
      },
    },
    { experimental_discoverable: false },
  );

  const issuer = directory?.githubWatch?.mentions;

  const authority: MentionAuthority | undefined = issuer && {
    async resolve() {
      const bindings = await issuer.resolve();

      if (!bindings.length) return [];
      const mode = await selectedConnection();

      return bindings.filter(
        (binding) => binding.identity.mode === mode && !isExcludedRepo(binding.repository),
      );
    },
    receive: (input) => issuer.receive(input),
    reconcileCheck: (binding) => watches.wake(binding),
  };

  const mentions =
    authority &&
    new GitHubMentions(db, authority, {
      ready: () => !lifetime.signal.aborted && api.experimental_connectorReady?.() === true,
      events: provider.events,
      app: async (binding, query) => {
        if (binding.identity.mode !== "app" || isExcludedRepo(binding.repository))
          throw new Error("GitHub App unavailable");

        return githubApp.readMentionQuery(
          binding.repository,
          binding.identity.appId,
          query,
          lifetime.signal,
          { installationId: binding.identity.installationId, repositoryId: binding.repositoryId },
        );
      },
      personal: async (binding, query) => {
        if (binding.identity.mode !== "personal" || isExcludedRepo(binding.repository))
          throw new Error("Personal GitHub unavailable");

        return personalResponse(
          await personalGh(
            ["api", "graphql", "--include", "-f", "query=" + query],
            30000,
            lifetime.signal,
          ),
        );
      },
    });

  async function visibleBindings(
    input: z.infer<typeof mentionTarget>,
    context: ExperimentalPluginRpcHandlerContext,
  ) {
    if (
      !mentions ||
      !context?.experimental_humanActionContext?.ownerInteractive ||
      context.callerSurface !== "app" ||
      isExcludedRepo(input.repo)
    )
      return [];
    const bindings = await mentions.bindings(context);

    if (
      !context.experimental_humanActionContext?.ownerInteractive ||
      context.experimental_signal.aborted
    )
      return [];

    return bindings.filter(
      (binding) =>
        binding.repository.toLowerCase() === input.repo.toLowerCase() &&
        binding.number === input.number &&
        binding.kind === input.kind,
    );
  }

  const draftHandlers = createDraftHandlers({
    api,
    authority: privateDraftAuthority(api, db, autoSolve.launches.claims, watches.connection),
    db,
    discovery,
    githubApp,
    selectedConnection,
    isExcludedRepo,
  });

  function launchReader(context: ExperimentalPluginRpcHandlerContext) {
    const caller = context.experimental_callerUser;

    return caller ? api.sdk.forCaller(caller) : null;
  }

  function autoSolveForCaller(context: ExperimentalPluginRpcHandlerContext, manual = false) {
    const caller = context.experimental_caller;
    const user = context.experimental_callerUser;
    const owner = user?.role === "owner" && user.userId === "local-owner";

    if (caller.kind === "plugin" && caller.pluginId === "state-machines" && (!user || owner))
      return autoSolve;

    const session = context.experimental_humanActionContext;

    if (
      manual &&
      caller.kind === "client" &&
      context.callerSurface === "app" &&
      owner &&
      session?.ownerInteractive &&
      session.ownerKey &&
      session.expiresAt > Date.now() &&
      !context.experimental_signal.aborted
    )
      return autoSolve;
    throw new Error("Only State Machines or the workflow owner can control Auto Solve.");
  }

  function parseStringArray(raw: string): string[] {
    return z.array(z.string()).parse(JSON.parse(raw));
  }

  function rowToItem(row: z.infer<typeof cachedRowSchema>): CachedItem {
    const item: CachedItem = {
      ...storedMetaSchema.parse(JSON.parse(row.meta)),
      repo: String(row.repo),
      number: Number(row.number),
      kind: row.kind === "pr" ? "pr" : "issue",
      title: String(row.title),
      state: String(row.state),
      author: String(row.author),
      labels: parseStringArray(row.labels),
      assignees: parseStringArray(row.assignees),
      url: String(row.url),
      body: String(row.body),
      updatedAt: String(row.updated_at),
    };

    if (row.pull_review !== null) item.pullReview = row.pull_review;

    if (row.pull_merge !== null) item.pullMerge = row.pull_merge;

    return item;
  }

  function listCachedItems(options: {
    kind?: "issue" | "pr";
    repo?: string;
    query?: string;
    state?: "open" | "closed";
    assignee?: string;
    includeBody?: boolean;
    limit?: number;
  }): CachedItem[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.kind !== undefined) {
      clauses.push("kind = ?");
      params.push(options.kind);
    }

    if (options.repo !== undefined) {
      clauses.push("repo = ?");
      params.push(options.repo);
    }

    if (options.state === "open") {
      clauses.push("state = 'OPEN'");
    } else if (options.state === "closed") {
      clauses.push("state != 'OPEN'");
    }

    if (options.assignee !== undefined) {
      clauses.push("assignees LIKE ?");
      params.push(`%${JSON.stringify(options.assignee)}%`);
    }

    const query = options.query?.trim() ?? "";

    if (query.length > 0) {
      clauses.push("(title LIKE ? OR CAST(number AS TEXT) LIKE ? OR repo LIKE ?)");
      const like = `%${query.replace(/^#/, "")}%`;
      params.push(like, like, like);
    }

    if (exclusions.length > 0) {
      const excludedCanonical = new Set(
        exclusions.map((excluded) => canonicalRepo(excluded).toLowerCase()),
      );

      const excludedNames = new Set<string>([
        ...exclusions.map((excluded) => excluded.toLowerCase()),
        ...excludedCanonical,
      ]);

      for (const [origin, canonical] of repoAliases) {
        if (excludedCanonical.has(canonical.toLowerCase())) {
          excludedNames.add(origin);
        }
      }

      const excludedList = [...excludedNames];
      clauses.push(`lower(repo) NOT IN (${excludedList.map(() => "?").join(", ")})`);
      params.push(...excludedList);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitClause = options.limit !== undefined ? "LIMIT ?" : "";

    if (options.limit !== undefined) {
      params.push(options.limit);
    }

    const columns =
      options.includeBody === false
        ? "repo, number, kind, title, state, author, labels, assignees, url, '' AS body, updated_at, pull_review, pull_merge, meta"
        : "*";

    const rows = db
      .prepare(
        `SELECT ${columns} FROM items ${where} ORDER BY updated_at DESC, number DESC ${limitClause}`,
      )
      .all(...params);

    return rows
      .map((row) => rowToItem(cachedRowSchema.parse(row)))
      .filter((item) => !isExcludedRepo(item.repo));
  }

  function getCachedItem(kind: "issue" | "pr", repo: string, number: number): CachedItem | null {
    const row = db
      .prepare("SELECT * FROM items WHERE repo = ? AND kind = ? AND number = ?")
      .get(repo, kind, number);

    return row === undefined ? null : rowToItem(cachedRowSchema.parse(row));
  }

  function replaceRepoRows(repo: string, items: CachedItem[], originRepo: string): void {
    const insert = db.prepare(
      `INSERT INTO items (repo, number, kind, title, state, author, labels, assignees, url, body, updated_at, pull_review, pull_merge, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    db.transaction(() => {
      db.prepare("DELETE FROM items WHERE repo IN (?, ?)").run(repo, originRepo);

      for (const item of items) {
        insert.run(
          item.repo,
          item.number,
          item.kind,
          item.title,
          item.state,
          item.author,
          JSON.stringify(item.labels),
          JSON.stringify(item.assignees),
          item.url,
          item.body,
          item.updatedAt,
          item.pullReview ?? null,
          item.pullMerge ?? null,
          metaJson(item),
        );
      }
    })();
  }

  function patchCachedItem(
    kind: "issue" | "pr",
    repo: string,
    number: number,
    patch: { state?: string; assignees?: string[]; labels?: string[] },
  ): void {
    if (patch.state !== undefined) {
      db.prepare(
        "UPDATE items SET state = ?, pull_review = NULL, pull_merge = NULL WHERE repo = ? AND kind = ? AND number = ?",
      ).run(patch.state, repo, kind, number);
    }

    if (patch.assignees !== undefined) {
      db.prepare(
        "UPDATE items SET assignees = ? WHERE repo = ? AND kind = 'issue' AND number = ?",
      ).run(JSON.stringify(patch.assignees), repo, number);
    }

    if (patch.labels !== undefined) {
      db.prepare(
        "UPDATE items SET labels = ? WHERE repo = ? AND kind = 'issue' AND number = ?",
      ).run(JSON.stringify(patch.labels), repo, number);
    }

    api.realtime.publish("data-changed", {});
  }

  const renameChecked = new Set<string>();

  async function resolveRenamedRows(active: Set<string>, signal?: AbortSignal): Promise<void> {
    const callSignal = combineSignals(signal);

    const stored = z
      .array(z.object({ repo: z.string() }))
      .parse(db.prepare("SELECT DISTINCT repo FROM items").all());

    for (const { repo } of stored) {
      callSignal.throwIfAborted();
      const key = repo.toLowerCase();

      if (active.has(key) || renameChecked.has(key) || isExcludedRepo(repo) || !isRepoName(repo))
        continue;
      const [owner, name] = repo.split("/");
      let canonical: string | null;

      try {
        const raw = await gh(
          [
            "api",
            "graphql",
            "--hostname",
            GH_HOST,
            "-f",
            `query=${repositoryNameQuery}`,
            "-f",
            `owner=${owner}`,
            "-f",
            `name=${name}`,
          ],
          30_000,
          callSignal,
        );

        canonical =
          repositoryNameSchema.parse(JSON.parse(raw)).data.repository?.nameWithOwner ?? null;
        renameChecked.add(key);
      } catch (error) {
        callSignal.throwIfAborted();
        api.log.warn(`could not check ${repo} for a rename: ${errorMessage(error)}`);
        continue;
      }

      if (canonical === null || canonical.toLowerCase() === key) continue;
      await rememberRepoAlias(repo, canonical);
      const target = canonical;

      db.transaction(() => {
        if (active.has(target.toLowerCase())) {
          db.prepare("DELETE FROM items WHERE repo = ?").run(repo);
        } else {
          db.prepare("UPDATE OR REPLACE items SET repo = ? WHERE repo = ?").run(target, repo);
        }
      })();
      api.log.info(`${repo} was renamed to ${target}; moved its cached rows`);
    }
  }

  type MergeRecheckState = { kind: "idle" } | { kind: "pending"; controller: AbortController };

  type SyncLoopState =
    | { kind: "syncing"; failures: number }
    | { kind: "sleeping"; failures: number; wake: () => void }
    | { kind: "stopped" };

  let mergeRecheck: MergeRecheckState = { kind: "idle" };
  let syncLoop: SyncLoopState = { kind: "stopped" };

  function cancelMergeRecheck(): void {
    switch (mergeRecheck.kind) {
      case "idle":
        return;
      case "pending":
        mergeRecheck.controller.abort();
        mergeRecheck = { kind: "idle" };

        return;
      default:
        return assertNever(mergeRecheck);
    }
  }

  function resetSyncFailures(): void {
    switch (syncLoop.kind) {
      case "syncing":
        syncLoop = { kind: "syncing", failures: 0 };

        return;
      case "sleeping":
        syncLoop = { ...syncLoop, failures: 0 };

        return;
      case "stopped":
        return;
      default:
        return assertNever(syncLoop);
    }
  }

  async function resolveUnknownMerges(signal: AbortSignal): Promise<number> {
    const rows = z
      .array(z.object({ repo: repoNameSchema, number: itemNumberSchema }))
      .parse(
        db
          .prepare(
            "SELECT repo, number FROM items WHERE kind = 'pr' AND state = 'OPEN' AND pull_merge = 'UNKNOWN' ORDER BY updated_at DESC LIMIT ?",
          )
          .all(MERGE_RECHECK_LIMIT),
      )
      .filter(({ repo }) => !isExcludedRepo(repo));

    if (rows.length === 0) return 0;

    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };

      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, MERGE_RECHECK_DELAY_MS);

      signal.addEventListener("abort", onAbort, { once: true });
    });

    if (signal.aborted) return 0;
    let updated = 0;
    const byRepo = new Map<string, number[]>();

    for (const { repo, number } of rows) byRepo.set(repo, [...(byRepo.get(repo) ?? []), number]);

    const update = db.prepare(
      `UPDATE items SET pull_merge = ?,
         pull_review = CASE WHEN ? = 'CONFLICTING' AND pull_review IS NOT 'draft' THEN 'conflicts' ELSE pull_review END
       WHERE repo = ? AND kind = 'pr' AND number = ? AND state = 'OPEN' AND pull_merge = 'UNKNOWN'`,
    );

    for (const [repo, numbers] of byRepo) {
      if (signal.aborted) return updated;

      if (isRepoInBackoff(repo)) continue;
      const [owner, name] = repo.split("/");

      const fields = numbers
        .map(
          (number) => `pr${number}: pullRequest(number: ${number}) { mergeStateStatus mergeable }`,
        )
        .join(" ");

      try {
        const raw = await gh(
          [
            "api",
            "graphql",
            "--hostname",
            GH_HOST,
            "-f",
            `query=query MergeStates($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
            "-f",
            `owner=${owner}`,
            "-f",
            `name=${name}`,
          ],
          30_000,
          signal,
        );

        if (signal.aborted) return updated;
        const states = mergeStatesSchema.parse(JSON.parse(raw)).data.repository;

        db.transaction(() => {
          for (const number of numbers) {
            const state = states[`pr${number}`];

            if (state === undefined || state === null || state.mergeStateStatus === "UNKNOWN")
              continue;
            updated += update.run(state.mergeStateStatus, state.mergeable, repo, number).changes;
          }
        })();
      } catch (error) {
        if (!signal.aborted) {
          api.log.warn(`could not recheck merge state in ${repo}: ${errorMessage(error)}`);
        }
      }
    }

    return updated;
  }

  type ActiveSync = {
    promise: Promise<z.infer<typeof syncResultSchema>>;
    controller: AbortController;
    waiters: number;
    settled: boolean;
    manual: boolean;
  };

  let syncing: ActiveSync | null = null;

  async function syncAll(
    signal?: AbortSignal,
    options: { manual?: boolean } = {},
  ): Promise<z.infer<typeof syncResultSchema>> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
    }

    const manual = options.manual ?? false;

    if (manual) {
      repoFailureBackoff.clear();

      if (syncing !== null && !syncing.manual) {
        await raceWithAbort(
          syncing.promise.catch(() => undefined),
          signal,
        );

        if (signal?.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error("Aborted");
        }
      }
    }

    if (syncing === null) {
      const controller = new AbortController();

      const active: ActiveSync = {
        controller,
        waiters: 0,
        settled: false,
        manual,
        promise: runSync(combineSignals(controller.signal), { manual })
          .finally(() => watches.sync(combineSignals(controller.signal)))
          .finally(() => {
            active.settled = true;

            if (syncing === active) syncing = null;
          }),
      };

      syncing = active;
    }

    const active = syncing;
    active.waiters += 1;

    if (signal !== undefined) {
      let released = false;

      const onAbort = () => {
        if (released || active.settled) return;
        released = true;
        active.waiters -= 1;

        if (active.waiters === 0) active.controller.abort(signal.reason);
      };

      const cleanup = () => {
        signal.removeEventListener("abort", onAbort);
      };

      signal.addEventListener("abort", onAbort, { once: true });
      void active.promise.then(cleanup, cleanup);
    }

    return raceWithAbort(active.promise, signal);
  }

  async function runSync(
    signal?: AbortSignal,
    options: { manual?: boolean } = {},
  ): Promise<{ repos: number; items: number }> {
    const manual = options.manual ?? false;
    const runSignal = combineSignals(signal);
    runSignal.throwIfAborted();
    cancelMergeRecheck();

    if (mentions) {
      await mentions.sync(manual ? "refresh" : "poll");
      runSignal.throwIfAborted();
      api.realtime.publish("data-changed", {});
    }

    try {
      await checkAuth(runSignal);
    } catch (error) {
      if (runSignal.aborted) throw error;
      api.realtime.publish("data-changed", {});
      throw error;
    }

    let viewer: string;

    try {
      viewer = await refreshViewer(runSignal);
    } catch (error) {
      if (runSignal.aborted) throw error;
      syncWarnings = [
        "Could not read the signed-in GitHub account; any displayed rows are from the previous sync.",
      ];
      api.realtime.publish("data-changed", {});
      throw ghUnavailable(`could not read the signed-in GitHub account: ${errorMessage(error)}`);
    }

    const catalog = await discoverCatalogSnapshot(true, runSignal);
    const repos = catalog.repos.filter(({ repo }) => !isExcludedRepo(repo));

    const warnings: string[] = [];
    const synced = new Map<string, number>();
    let failed = 0;
    let lastFailure = "";

    const { company } = await syncConnectionContext(repos.length > 0);

    const now = Date.now();
    const toFetch: typeof repos = [];
    let skippedBackoff = 0;

    for (const entry of repos) {
      const repoKey = canonicalRepo(entry.repo).toLowerCase();
      const backoff = manual ? undefined : repoFailureBackoff.get(repoKey);

      if (backoff !== undefined && now < backoff.retryAfter) {
        skippedBackoff += 1;
        warnings.push(
          `Sync paused for ${entry.repo} until ${new Date(backoff.retryAfter).toISOString()}; any displayed rows are from the previous sync.`,
        );
        continue;
      }

      toFetch.push(entry);
    }

    let consecutiveOutages = 0;
    let stopReason: string | null = null;

    for (let offset = 0; offset < toFetch.length; offset += 2) {
      runSignal.throwIfAborted();

      type Outcome = { repo: string } & (
        | { fetched: Awaited<ReturnType<typeof fetchRepoItems>> }
        | { error: unknown }
      );

      const batch = toFetch.slice(offset, offset + 2).filter(({ repo }) => !isExcludedRepo(repo));

      const results = await Promise.all(
        batch.map(async ({ repo }): Promise<Outcome> => {
          try {
            return {
              repo,
              fetched: await fetchRepoItems(
                (args) => gh(args, 30_000, runSignal, company ? "app" : "personal"),
                repo,
                viewer,
                company,
              ),
            };
          } catch (error) {
            return { repo, error };
          }
        }),
      );

      runSignal.throwIfAborted();

      for (const result of results) {
        const { repo } = result;

        if (isExcludedRepo(repo)) continue;

        try {
          if ("error" in result) throw result.error;
          await rememberRepoAlias(repo, result.fetched.repo);

          if (isExcludedRepo(repo)) continue;
          replaceRepoRows(result.fetched.repo, result.fetched.items, repo);
          clearRepoBackoff(repo, result.fetched.repo);
          synced.set(result.fetched.repo.toLowerCase(), result.fetched.items.length);
          consecutiveOutages = 0;

          if (result.fetched.basic) {
            warnings.push(
              `GitHub restricted pull request details for ${repo}. Checks and review status are unavailable.`,
            );
          }
        } catch (error) {
          if (isExcludedRepo(repo)) continue;
          failed += 1;
          const failure = syncFailure(error);
          lastFailure = failure.message;
          warnings.push(`Sync failed for ${repo}; ${lastFailure}`);

          consecutiveOutages = failure.kind === "unavailable" ? consecutiveOutages + 1 : 0;

          if (failure.kind === "throttled" || consecutiveOutages >= 2) stopReason = lastFailure;

          if (
            failure.kind === "permission" ||
            failure.kind === "authentication" ||
            failure.kind === "missing"
          ) {
            const repoKey = canonicalRepo(repo).toLowerCase();
            const previous = repoFailureBackoff.get(repoKey);
            const failures = (previous?.failures ?? 0) + 1;
            const retryAfter = Date.now() + repoBackoffDelayMs(failures);

            repoFailureBackoff.set(repoKey, {
              failures,
              retryAfter,
              lastError: lastFailure,
            });

            if (previous === undefined || previous.lastError !== lastFailure) {
              api.log.warn(`sync failed for ${repo}: ${lastFailure}`);
            }
          } else {
            api.log.warn(`sync failed for ${repo}: ${lastFailure}`);
          }
        }
      }

      if (stopReason !== null) {
        const skipped = toFetch.length - offset - 2;

        if (skipped > 0) {
          warnings.push(
            `${stopReason} Skipped ${skipped} ${skipped === 1 ? "repository" : "repositories"}. Cached rows may be outdated.`,
          );
        }

        break;
      }
    }

    syncWarnings = warnings;

    if (failed > 0 && synced.size === 0) {
      api.realtime.publish("data-changed", {});
      throw ghUnavailable(`sync failed for all ${failed} repo(s); last error: ${lastFailure}`);
    }

    const total = [...synced.values()].reduce((sum, count) => sum + count, 0);
    const activeRepoNames = new Set<string>();

    for (const { repo } of repos) {
      if (!isExcludedRepo(repo)) activeRepoNames.add(canonicalRepo(repo).toLowerCase());
    }

    const repoCount = synced.size;

    runSignal.throwIfAborted();

    const skippedAll = toFetch.length === 0 && skippedBackoff > 0;

    if (
      stopReason === null &&
      !skippedAll &&
      failed === 0 &&
      skippedBackoff === 0 &&
      catalog.warnings.length === 0
    ) {
      await resolveRenamedRows(activeRepoNames, runSignal);
    }

    runSignal.throwIfAborted();

    if (!skippedAll) {
      await api.storage.kv.set("sync-cursor", {
        lastSyncedAt: new Date().toISOString(),
      });
    }

    api.realtime.publish("data-changed", { items: total });

    if (!skippedAll) {
      api.log.info(`synced ${total} item(s) across ${repoCount} repo(s)`);
    }

    cancelMergeRecheck();

    if (stopReason === null && !skippedAll) {
      const recheckController = new AbortController();
      mergeRecheck = { kind: "pending", controller: recheckController };
      const recheckSignal = AbortSignal.any([lifetime.signal, recheckController.signal]);

      void resolveUnknownMerges(recheckSignal)
        .then(
          (updated) => {
            if (updated > 0 && !recheckSignal.aborted) {
              api.realtime.publish("data-changed", { items: updated });
            }
          },
          (error) => {
            if (!recheckSignal.aborted) {
              api.log.warn(`merge state recheck failed: ${errorMessage(error)}`);
            }
          },
        )
        .finally(() => {
          if (mergeRecheck.kind === "pending" && mergeRecheck.controller === recheckController) {
            mergeRecheck = { kind: "idle" };
          }
        });
    }

    resetSyncFailures();

    return { repos: repoCount, items: total };
  }

  function currentSleepFailures(fallback: number): number {
    return syncLoop.kind === "sleeping" ? syncLoop.failures : fallback;
  }

  api.background.service("sync", {
    async start(signal) {
      syncLoop = { kind: "syncing", failures: 0 };

      try {
        while (!signal.aborted) {
          let delayMs = SYNC_INTERVAL_MS;
          let nextFailures = 0;

          try {
            await autoSolve.reconcileCleanup(signal);
            await syncAll(signal);
            nextFailures = 0;
          } catch (error) {
            if (signal.aborted) break;

            if (isNeedsConfigurationError(error)) {
              api.status.needsConfiguration(error.message);
            } else if (!isGhUnavailableError(error)) {
              throw error;
            }

            const currentFailures = syncLoop.kind === "syncing" ? syncLoop.failures : 0;
            nextFailures = currentFailures + 1;
            delayMs = Math.min(SYNC_RETRY_BASE_MS * 2 ** (nextFailures - 1), SYNC_RETRY_MAX_MS);
            api.log.warn(
              `sync failed (retry in ${Math.round(delayMs / 1000)}s): ${errorMessage(error)}`,
            );
          }

          if (signal.aborted) break;
          await new Promise<void>((resolve) => {
            const wake = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", wake);
              resolve();
            };

            const timer = setTimeout(() => {
              signal.removeEventListener("abort", wake);
              resolve();
            }, delayMs);

            signal.addEventListener("abort", wake, { once: true });
            syncLoop = { kind: "sleeping", failures: nextFailures, wake };
          });

          if (!signal.aborted) {
            syncLoop = { kind: "syncing", failures: currentSleepFailures(nextFailures) };
          }
        }
      } finally {
        syncLoop = { kind: "stopped" };
      }
    },
  });

  try {
    await checkAuth();
  } catch (error) {
    if (isNeedsConfigurationError(error)) {
      api.status.needsConfiguration(error.message);
    } else if (isGhUnavailableError(error)) {
      api.log.warn(error.message);
    } else {
      throw error;
    }
  }

  function linkKey(kind: "issue" | "pr", repo: string, number: number): string {
    return `link:${kind}:${repo}#${number}`;
  }

  async function addLink(link: ThreadLink): Promise<void> {
    const key = linkKey(link.kind, link.repo, link.number);
    const existing = (await api.storage.kv.get<ThreadLink[]>(key)) ?? [];
    await api.storage.kv.set(key, [...existing, link]);
    api.realtime.publish("links-changed", { key });
  }

  async function listAllLinks(): Promise<Record<string, ThreadLink[]>> {
    const keys = await api.storage.kv.list("link:");
    const result: Record<string, ThreadLink[]> = {};

    for (const key of keys) {
      const links = await api.storage.kv.get<ThreadLink[]>(key);

      if (links !== undefined && links.length > 0) {
        result[key.slice("link:".length)] = links;
      }
    }

    return result;
  }

  async function resolveProjectId(repo: string): Promise<string> {
    const repos = await discoverRepos();
    const info = repos.find((entry) => entry.repo === repo);

    if (info?.projectId != null) return info.projectId;
    const { defaultProject } = await settings.get();

    if (defaultProject) return defaultProject;
    throw new Error(
      `No Omnyo project is attached to ${repo}. Create a project whose checkout has ` +
        "that origin remote, or set the defaultProject plugin setting.",
    );
  }

  async function spawnOnItem(
    kind: "issue" | "pr",
    repo: string,
    number: number,
    focus?: ReviewFocus,
  ): Promise<{ threadId: string }> {
    const item = getCachedItem(kind, repo, number);
    const title = item?.title ?? `${kind === "pr" ? "PR" : "issue"} #${number}`;
    const projectId = await resolveProjectId(repo);
    const ref = `${repo}#${number}`;

    const prompt = focus
      ? focusPrompt(repo, number, focus)
      : kind === "issue"
        ? [
            `Work on GitHub issue ${ref}: ${title}`,
            "",
            "Read the full issue and its comments first:",
            `  gh issue view ${number} -R ${repo} --comments`,
            "",
            item !== null && item.body.length > 0
              ? `Issue description:\n\n${item.body}`
              : "(no cached description — read it with the command above)",
            "",
            "Implement a fix or the requested change in this checkout. " +
              `If you open a pull request, include "Fixes #${number}" in its body.`,
          ].join("\n")
        : [
            `Review GitHub pull request ${ref}: ${title}`,
            "",
            "Read the PR and its diff:",
            `  gh pr view ${number} -R ${repo} --comments`,
            `  gh pr diff ${number} -R ${repo}`,
            "",
            "Review the change for correctness, missing tests, and design issues. " +
              "Summarize your findings with file/line references. Do not push " +
              "changes or post to GitHub unless asked.",
          ].join("\n");

    const thread = await api.sdk.threads.spawn({
      projectId,
      environment: { type: "project-default" },
      title: sliceUtf16Head(`${ref}: ${title}`, 120),
      prompt,
    });

    await addLink({
      kind,
      repo,
      number,
      threadId: thread.id,
      createdAt: new Date().toISOString(),
    });
    api.log.info(`spawned thread ${thread.id} for ${kind} ${ref}`);

    return { threadId: thread.id };
  }

  let viewerCache: { kind: "app" | "personal"; login: string; fetchedAt: number } | null = null;

  async function getViewer(): Promise<string> {
    if (viewerCache !== null && Date.now() - viewerCache.fetchedAt < 60 * 60_000) {
      return viewerCache.login;
    }

    return await refreshViewer();
  }

  async function refreshViewer(signal?: AbortSignal): Promise<string> {
    if (githubApp) {
      const status = await githubApp.status();

      if ((await selectedConnection(status)) === "app" && status.connected && status.appSlug) {
        const login = `${status.appSlug}[bot]`;
        viewerCache = { kind: "app", login, fetchedAt: Date.now() };

        return login;
      }
    }

    const raw = await gh(["api", "user"], 15_000, signal);
    const login = ghLoginSchema.parse(JSON.parse(raw)).login;

    if (login.length === 0) throw new Error("could not resolve the gh viewer login");
    viewerCache = { kind: "personal", login, fetchedAt: Date.now() };

    return login;
  }

  const assignableCache = new Map<string, { items: string[]; fetchedAt: number }>();
  const labelsCache = new Map<string, { items: string[]; fetchedAt: number }>();

  async function cachedRepoList<T>(
    cache: Map<string, { items: string[]; fetchedAt: number }>,
    path: string,
    schema: z.ZodType<T>,
    pick: (entry: T) => string,
  ): Promise<string[]> {
    const cached = cache.get(path);

    if (cached !== undefined && Date.now() - cached.fetchedAt < 10 * 60_000) {
      return cached.items;
    }

    const raw = await gh(["api", path], 15_000);

    const items = z
      .array(schema)
      .parse(JSON.parse(raw))
      .map(pick)
      .filter((value) => value.length > 0)
      .sort((a, b) => a.localeCompare(b));

    cache.set(path, { items, fetchedAt: Date.now() });

    return items;
  }

  function getAssignableUsers(repo: string): Promise<string[]> {
    return cachedRepoList(
      assignableCache,
      `repos/${repo}/assignees?per_page=100`,
      ghLoginSchema,
      (entry) => String(entry?.login ?? ""),
    );
  }

  function getRepoLabels(repo: string): Promise<string[]> {
    return cachedRepoList(
      labelsCache,
      `repos/${repo}/labels?per_page=100`,
      ghLabelSchema,
      (entry) => String(entry?.name ?? "").trim(),
    );
  }

  async function getItemActions(
    kind: "issue" | "pr",
    repo: string,
    number: number,
  ): Promise<z.infer<typeof itemActionsSchema>> {
    const [owner, name] = repoNameSchema.parse(repo).split("/");
    itemNumberSchema.parse(number);
    const fields = kind === "pr" ? "headRefOid isDraft mergeStateStatus" : "";

    const raw = await gh([
      "api",
      "graphql",
      "-f",
      `query=query($owner:String!,$name:String!){repository(owner:$owner,name:$name){viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed item:${kind === "pr" ? "pullRequest" : "issue"}(number:${number}){state viewerCanClose viewerCanReopen ${fields}}}}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
    ]);

    const permissionItem = z.object({
      state: z.enum(["OPEN", "CLOSED", "MERGED"]),
      viewerCanClose: z.boolean(),
      viewerCanReopen: z.boolean(),
    });

    const {
      data: { repository },
    } = z
      .object({
        data: z.object({
          repository: z
            .object({
              viewerPermission: repoPermissionSchema,
              mergeCommitAllowed: z.boolean(),
              squashMergeAllowed: z.boolean(),
              rebaseMergeAllowed: z.boolean(),
              item: permissionItem
                .extend({
                  headRefOid: z.string().optional(),
                  isDraft: z.boolean().optional(),
                  mergeStateStatus: z.string().optional(),
                })
                .nullable(),
            })
            .nullable(),
        }),
      })
      .parse(JSON.parse(raw));

    if (repository === null || repository.item === null)
      throw new Error(
        "GitHub could not find this repository or item, or your account cannot access it.",
      );

    const actions: z.infer<typeof itemActionsSchema> = {
      canClose: repository.item.viewerCanClose,
      canReopen: repository.item.viewerCanReopen,
      canMerge: false,
      mergeMethods: [],
      headOid: null,
      mergeBlockReason: null,
    };

    if (kind === "issue") return actions;

    const pull = permissionItem
      .extend({
        headRefOid: z.string().regex(/^[a-f0-9]{40}$/),
        isDraft: z.boolean(),
        mergeStateStatus: z.string(),
      })
      .parse(repository.item);

    actions.headOid = pull.headRefOid;

    if (repository.squashMergeAllowed) actions.mergeMethods.push("squash");

    if (repository.mergeCommitAllowed) actions.mergeMethods.push("merge");

    if (repository.rebaseMergeAllowed) actions.mergeMethods.push("rebase");

    if (!canWrite(repository.viewerPermission))
      actions.mergeBlockReason =
        "Your GitHub account needs write permission to merge this pull request.";
    else if (pull.state !== "OPEN")
      actions.mergeBlockReason = "This pull request is no longer open.";
    else if (pull.isDraft)
      actions.mergeBlockReason =
        "Mark this pull request ready for review on GitHub before merging.";
    else if (!["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pull.mergeStateStatus))
      actions.mergeBlockReason =
        "GitHub merge requirements are not met. Check reviews, required checks, conflicts, and branch rules on GitHub.";
    else if (actions.mergeMethods.length === 0)
      actions.mergeBlockReason = "This repository has no enabled merge method.";
    actions.canMerge = actions.mergeBlockReason === null;

    return actions;
  }

  async function setItemState(
    kind: "issue" | "pr",
    repo: string,
    number: number,
    state: "open" | "closed",
  ): Promise<{ ok: true }> {
    const actions = await getItemActions(kind, repo, number);

    if (!(state === "closed" ? actions.canClose : actions.canReopen))
      throw new Error(
        "Your GitHub account does not have permission to change this item's state, or it is already in that state.",
      );
    await gh([kind, state === "closed" ? "close" : "reopen", String(number), "-R", repo]);
    patchCachedItem(kind, repo, number, { state: state === "closed" ? "CLOSED" : "OPEN" });

    return { ok: true };
  }

  function mapComments(
    comments:
      | ReadonlyArray<{
          author?: { login?: string | null } | null;
          body: string;
          createdAt?: string | null;
        }>
      | undefined,
  ) {
    return (comments ?? []).map((comment) => ({
      author: String(comment.author?.login ?? ""),
      body: comment.body,
      createdAt: String(comment.createdAt ?? ""),
    }));
  }

  async function editIssueList(
    repo: string,
    number: number,
    current: string[],
    next: string[],
    flag: "assignee" | "label",
    joined: boolean,
  ): Promise<boolean> {
    const add = next.filter((value) => !current.includes(value));
    const remove = current.filter((value) => !next.includes(value));

    if (add.length === 0 && remove.length === 0) return false;
    const args = ["issue", "edit", String(number), "-R", repo];

    if (joined) {
      if (add.length > 0) args.push(`--add-${flag}`, add.join(","));

      if (remove.length > 0) args.push(`--remove-${flag}`, remove.join(","));
    } else {
      for (const value of add) args.push(`--add-${flag}`, value);

      for (const value of remove) args.push(`--remove-${flag}`, value);
    }

    await gh(args);

    return true;
  }

  const ORIGIN_ROOTS_CACHE_TTL_MS = 5 * 60_000;

  const originRootsCache = new Map<
    string,
    { hostId: string; roots: string[]; expiresAt: number }
  >();

  api.rpc.register(
    retentionContract,
    {
      async gitRetentionEvidence({ repo, projectId, candidateBranches }, context) {
        const caller = context.experimental_caller;

        if (caller.kind !== "plugin" || caller.pluginId !== "omnyo--storage-retention")
          throw new Error("Only Storage & retention may request Git cleanup evidence.");

        const signal = context.experimental_signal;
        const key = repo.toLowerCase();

        async function resolveOriginRoots(): Promise<{
          hostId: string;
          sourceRoots: string[];
          projectIdExists: boolean;
        }> {
          const [{ primaryHostId: hostId }, projects] = await Promise.all([
            api.sdk.system.config(),
            api.sdk.projects.list({ includePersonal: true }),
          ]);

          const project = projects.find((entry) => entry.id === projectId);

          if (!project || !hostId) {
            return { hostId: hostId ?? "", sourceRoots: [], projectIdExists: false };
          }

          const sourceRoots = project.sources.flatMap((source) =>
            source.type === "local_path" && source.hostId === hostId ? [source.path] : [],
          );

          return { hostId, sourceRoots, projectIdExists: true };
        }

        async function listEnvironmentRoots(hostId: string): Promise<string[]> {
          const roots: string[] = [];

          for (let offset = 0; ; offset += 100) {
            const page = await api.sdk.environments.list({ hostId, limit: 100, offset });

            for (const env of page) {
              if (
                env.projectId === projectId &&
                env.isGitRepo &&
                env.path &&
                env.status !== "destroyed" &&
                !roots.includes(env.path)
              ) {
                roots.push(env.path);
              }
            }

            if (page.length < 100) break;
          }

          return roots;
        }

        async function requireOrigin() {
          const unavailable = new Error("Repository is not an enabled origin for this project.");

          if (canonicalRepo(repo).toLowerCase() !== key || isExcludedRepo(repo)) throw unavailable;

          // INVARIANT: Retention must not rely on an offline catalog or a renamed origin; only root resolution is cached (5m), live discovery always runs.
          async function matches(hostId: string, roots: string[]) {
            if (!roots.length) return false;
            const { repos } = await discovery.call("discover", { roots }, { hostId, signal });

            return repos.some((entry) => entry.repo.toLowerCase() === key);
          }

          const cacheKey = `${projectId}\0${key}`;
          const now = Date.now();
          const cached = originRootsCache.get(cacheKey);

          if (cached !== undefined && cached.expiresAt > now) {
            if (cached.roots.length > 0 && (await matches(cached.hostId, cached.roots))) {
              return;
            }

            originRootsCache.delete(cacheKey);
          }

          const resolved = await resolveOriginRoots();

          if (!resolved.projectIdExists || !resolved.hostId) {
            throw unavailable;
          }

          if (await matches(resolved.hostId, resolved.sourceRoots)) {
            originRootsCache.set(cacheKey, {
              hostId: resolved.hostId,
              roots: resolved.sourceRoots,
              expiresAt: Date.now() + ORIGIN_ROOTS_CACHE_TTL_MS,
            });

            return;
          }

          const envRoots = await listEnvironmentRoots(resolved.hostId);

          if (await matches(resolved.hostId, envRoots)) {
            originRootsCache.set(cacheKey, {
              hostId: resolved.hostId,
              roots: envRoots,
              expiresAt: Date.now() + ORIGIN_ROOTS_CACHE_TTL_MS,
            });

            return;
          }

          throw unavailable;
        }

        if (isExcludedRepo(repo)) return { repo, blocked: "excluded" as const };
        await requireOrigin();

        try {
          const raw = await gh(gitRetentionArgs(repo), 30_000, signal);
          const evidence = gitRetentionEvidence(repo, raw);

          const candidateSet = candidateBranches === undefined ? null : new Set(candidateBranches);

          const needsBranchList =
            candidateSet === null
              ? evidence.merged.length > 0
              : candidateSet.size > 0 && evidence.merged.some((pr) => candidateSet.has(pr.branch));

          const verified = needsBranchList
            ? verifyBranchList(evidence, await gh(branchListArgs(repo), 30_000, signal))
            : evidence;

          return verified;
        } catch (error) {
          if (error instanceof RepositoryNotAuthorized)
            return { repo, blocked: "app-access" as const };
          throw error;
        }
      },
    },
    { experimental_discoverable: true },
  );

  api.rpc.register(githubRpcContract, {
    async mentionDrafts(input, context) {
      if (!mentions) return [];
      const bindings = await visibleBindings(input, context);

      return bindings.map((binding) => {
        const { state, observed, retryAt, expires } = mentions.status(binding);

        return {
          handle: binding.handle,
          mode: binding.identity.mode,
          state,
          observed,
          retryAt,
          expires,
          drafts: mentions.views(binding),
        };
      });
    },
    async saveMention(input, context) {
      if (!mentions) throw new Error("GitHub mentions unavailable");
      const bindings = await visibleBindings(input, context);

      const binding = bindings.find((value) =>
        mentions.views(value).some((draft) => draft.draftId === input.draftId),
      );

      if (!binding) throw new Error("Refresh the GitHub comment");
      await mentions.save(binding, input.draftId, input.version, input.body, context);

      return { ok: true as const };
    },
    ...draftHandlers.rpc,
    async itemActions({ kind, repo, number }) {
      return await getItemActions(kind, repo, number);
    },
    async setPullState({ repo, number, state }) {
      return await setItemState("pr", repo, number, state);
    },
    async mergePull({ repo, number, method, headOid }): Promise<{ ok: true }> {
      const actions = await getItemActions("pr", repo, number);

      if (!actions.canMerge)
        throw new Error(actions.mergeBlockReason ?? "GitHub merge requirements are not met.");

      if (actions.headOid !== headOid)
        throw new Error(
          "The pull request changed. Reload it and review the new commit before merging.",
        );

      if (!actions.mergeMethods.includes(method))
        throw new Error("This merge method is disabled for the repository.");

      const raw = await gh([
        "api",
        "--method",
        "PUT",
        `repos/${repo}/pulls/${number}/merge`,
        "-f",
        `sha=${headOid}`,
        "-f",
        `merge_method=${method}`,
      ]);

      const result = z.object({ merged: z.boolean() }).parse(JSON.parse(raw));

      if (!result.merged)
        throw new Error(
          "GitHub did not merge this pull request. Reload it and check its merge requirements.",
        );
      patchCachedItem("pr", repo, number, { state: "MERGED" });

      return { ok: true };
    },
    async repositorySettings(input) {
      return await getRepositorySettings(input.refresh);
    },

    async setRepoExcluded(input): Promise<{ ok: true }> {
      await setRepoExcluded(input.repo, input.excluded);

      return { ok: true };
    },

    async status() {
      if (ghAuthState.kind !== "ready") {
        void checkAuth().catch(() => {});
      }

      const cursor = await api.storage.kv.get<{
        lastSyncedAt: string;
      }>("sync-cursor");

      let catalog: CatalogSnapshot;

      if (repoCatalog.kind === "ready") {
        catalog = repoCatalog.snapshot;
      } else if (hasCatalogSnapshot) {
        catalog = currentCatalogSnapshot();
        void discoverCatalogSnapshot().catch(() => {});
      } else {
        catalog = await discoverCatalogSnapshot();
      }

      const repos = catalog.repos.filter(({ repo }) => !isExcludedRepo(repo));
      const auth = projectGhAuth(ghAuthState);

      return {
        ...auth,
        ...(mentions && { mentionDraftsEnabled: true }),
        repos,
        projects: catalog.projects,
        lastSyncedAt: cursor?.lastSyncedAt ?? null,
        warnings: [...catalog.warnings, ...syncWarnings],
        notices: catalog.notices,
        ...(draftHandlers.enabled && { botDraftsEnabled: true }),
      };
    },

    async counts() {
      const rows = z
        .array(
          z.object({
            repo: z.string(),
            kind: z.enum(["issue", "pr"]),
            count: z.number().int().nonnegative(),
          }),
        )
        .parse(
          db
            .prepare(
              "SELECT repo, kind, COUNT(*) AS count FROM items WHERE state = 'OPEN' GROUP BY repo, kind",
            )
            .all(),
        );

      let issues = 0;
      let prs = 0;

      for (const row of rows) {
        if (isExcludedRepo(row.repo)) continue;

        if (row.kind === "issue") issues += row.count;
        else prs += row.count;
      }

      const viewer = viewerCache?.kind === "personal" ? viewerCache.login : null;

      const needsReview =
        viewer === null
          ? null
          : listCachedItems({ kind: "pr", state: "open", includeBody: false }).filter(
              (item) => triage(item, viewer).group === "needs-review",
            ).length;

      const cursor = await api.storage.kv.get<{ lastSyncedAt: string }>("sync-cursor");
      const lastSyncedAt = cursor?.lastSyncedAt ?? null;

      return {
        issues,
        prs,
        needsReview,
        lastSyncedAt,
        stale:
          lastSyncedAt === null ||
          viewerCache === null ||
          ghAuthState.kind !== "ready" ||
          currentCatalogSnapshot().warnings.length > 0 ||
          currentCatalogSnapshot().notices.length > 0 ||
          syncWarnings.length > 0,
      };
    },

    async refresh() {
      return await syncAll(undefined, { manual: true });
    },

    async listItems(input) {
      return {
        items: listCachedItems({
          kind: input.kind,
          repo: input.repo,
          query: input.query,
          state: input.state,
          assignee: input.mine === true ? await getViewer() : undefined,
          includeBody: input.includeBody,
        }),
      };
    },

    async viewer() {
      return { login: await getViewer() };
    },

    async assignableUsers(input) {
      return { users: await getAssignableUsers(input.repo) };
    },

    async repositoryLabels(input) {
      return { labels: await getRepoLabels(input.repo) };
    },

    async setIssueState({ repo, number, state }): Promise<{ ok: true }> {
      return await setItemState("issue", repo, number, state);
    },

    async setAssignees({ repo, number, assignees }): Promise<{ ok: true; assignees: string[] }> {
      const next = [...new Set(assignees)];
      const current = getCachedItem("issue", repo, number)?.assignees ?? [];

      if (await editIssueList(repo, number, current, next, "assignee", true)) {
        patchCachedItem("issue", repo, number, { assignees: next });
      }

      return { ok: true, assignees: next };
    },

    async setLabels({ repo, number, labels }): Promise<{ ok: true; labels: string[] }> {
      const next = [...new Set(labels.map((label) => label.trim()).filter(Boolean))];

      const currentRaw = await gh(
        ["issue", "view", String(number), "-R", repo, "--json", "labels"],
        15_000,
      );

      const currentDetail = z
        .object({ labels: z.array(ghLabelSchema) })
        .parse(JSON.parse(currentRaw));

      const current = (currentDetail.labels ?? [])
        .map((label) => String(label?.name ?? "").trim())
        .filter((label) => label.length > 0);

      if (await editIssueList(repo, number, current, next, "label", false)) {
        patchCachedItem("issue", repo, number, { labels: next });
      }

      return { ok: true, labels: next };
    },

    async getIssue({ repo, number }) {
      const raw = await gh([
        "issue",
        "view",
        String(number),
        "-R",
        repo,
        "--json",
        "number,title,body,state,author,createdAt,updatedAt,labels,assignees,url,comments",
      ]);

      const detail = ghIssueSchema.parse(JSON.parse(raw));

      return {
        issue: {
          repo,
          number,
          title: String(detail.title ?? ""),
          state: String(detail.state ?? ""),
          author: String(detail.author?.login ?? ""),
          body: detail.body,
          labels: (detail.labels ?? []).map((label) => String(label?.name ?? "")),
          assignees: (detail.assignees ?? []).map((user) => String(user?.login ?? "")),
          url: String(detail.url ?? ""),
          updatedAt: String(detail.updatedAt ?? ""),
          comments: mapComments(detail.comments),
        },
      };
    },

    async reviewContext(input) {
      const connection = await selectedConnection();

      return reviewContext(input, connection === "personal", (args) =>
        gh(args, 30000, undefined, connection),
      );
    },
    async reviewChanges(input) {
      const read = (args: string[]) => gh(args, 30000, undefined, "personal");
      const context = await reviewContext(input, true, read);

      if (context.previous !== input.previous)
        throw new Error("Your review changed. Reload before comparing.");

      return { paths: await changedPaths(input.repo, input.previous, input.head, read) };
    },
    async submitReview(input): Promise<{ ok: true }> {
      await applyReview(input, (args) => gh(args, 30000, undefined, "personal"));
      api.realtime.publish("data-changed", {});

      return { ok: true };
    },
    async getPull({ repo, number, cached }) {
      const connection = await selectedConnection();
      const read = (args: string[]) => gh(args, 30000, undefined, connection);

      const prFields =
        "number,title,body,state,isDraft,author,createdAt,updatedAt,labels," +
        "assignees,url,baseRefName,headRefName,headRefOid,baseRefOid,additions,deletions," +
        "changedFiles,reviewDecision,mergeStateStatus,statusCheckRollup," +
        "comments,reviews,reviewRequests";

      const pages = (part: "files" | "comments") =>
        read([
          "api",
          "repos/" + repo + "/pulls/" + number + "/" + part + "?per_page=100",
          "--paginate",
          "--slurp",
        ]);

      const [viewRaw, reviewCommentsRaw, initialFiles] = await Promise.all([
        read(["pr", "view", String(number), "-R", repo, "--json", prFields]),
        pages("comments"),
        cached ? null : pages("files"),
      ]);

      const view = ghPullSchema.parse(JSON.parse(viewRaw));

      const filesUnchanged =
        cached !== undefined && cached.head === view.headRefOid && cached.base === view.baseRefOid;

      const filesRaw = filesUnchanged ? "[]" : (initialFiles ?? (await pages("files")));

      const checks = (view.statusCheckRollup ?? []).map((entry) => {
        const conclusion = String(entry.conclusion ?? entry.state ?? "").toUpperCase();

        const running =
          entry.conclusion === "" ||
          ["IN_PROGRESS", "QUEUED", "PENDING", "EXPECTED", "WAITING"].includes(
            String(entry.status ?? entry.state ?? "").toUpperCase(),
          );

        const status: "success" | "failure" | "pending" | "neutral" =
          conclusion === "SUCCESS"
            ? "success"
            : conclusion === "FAILURE" || conclusion === "ERROR" || conclusion === "TIMED_OUT"
              ? "failure"
              : running
                ? "pending"
                : "neutral";

        return {
          name: String(entry.name ?? entry.context ?? "check"),
          status,
          url: String(entry.detailsUrl ?? entry.targetUrl ?? ""),
        };
      });

      const reviewComments = z
        .array(ghReviewCommentSchema)
        .parse(parsePaginatedGhApi(reviewCommentsRaw));

      interface ReviewThread {
        id: number;
        side?: "LEFT" | "RIGHT" | null;
        originalLine?: number | null;
        path: string;
        line: number | null;
        diffHunk: string;
        comments: Array<{ author: string; body: string; createdAt: string }>;
      }

      const threadByRootId = new Map<number, ReviewThread>();

      for (const comment of reviewComments) {
        const id = Number(comment.id ?? NaN);
        const replyTo = Number(comment.in_reply_to_id ?? NaN);

        const entry = {
          author: String(comment.user?.login ?? ""),
          body: comment.body,
          createdAt: String(comment.created_at ?? ""),
        };

        const rootThread = Number.isFinite(replyTo) ? threadByRootId.get(replyTo) : undefined;

        if (rootThread !== undefined) {
          rootThread.comments.push(entry);

          if (Number.isFinite(id)) threadByRootId.set(id, rootThread);
          continue;
        }

        const line = Number(comment.line ?? NaN);

        const thread: ReviewThread = {
          id,
          side: comment.side ?? null,
          originalLine: comment.original_line ?? null,
          path: String(comment.path ?? ""),
          line: Number.isFinite(line) ? line : null,
          diffHunk: comment.diff_hunk,
          comments: [entry],
        };

        if (Number.isFinite(id)) threadByRootId.set(id, thread);
      }

      const reviewThreads = [...new Set(threadByRootId.values())];

      const files = z
        .array(ghPullFileSchema)
        .parse(parsePaginatedGhApi(filesRaw))
        .map((file) => {
          const patch = file.patch ?? null;

          return {
            path: String(file.filename ?? ""),
            status: String(file.status ?? "modified"),
            additions: Number(file.additions ?? 0),
            deletions: Number(file.deletions ?? 0),
            patch: patch !== null && patch.length <= 20_000 ? patch : null,
          };
        });

      return {
        filesUnchanged,
        pull: {
          repo,
          number,
          title: String(view.title ?? ""),
          state:
            view.isDraft === true && String(view.state ?? "") === "OPEN"
              ? "DRAFT"
              : String(view.state ?? ""),
          author: String(view.author?.login ?? ""),
          body: view.body,
          url: String(view.url ?? ""),
          createdAt: String(view.createdAt ?? ""),
          updatedAt: String(view.updatedAt ?? ""),
          baseRefName: String(view.baseRefName ?? ""),
          headRefName: String(view.headRefName ?? ""),
          headRefOid: view.headRefOid ?? "",
          baseRefOid: view.baseRefOid ?? "",
          additions: Number(view.additions ?? 0),
          deletions: Number(view.deletions ?? 0),
          changedFiles: Number(view.changedFiles ?? files.length),
          labels: (view.labels ?? []).map((label) => String(label?.name ?? "")),
          assignees: (view.assignees ?? []).map((user) => String(user?.login ?? "")),
          reviewDecision: String(view.reviewDecision ?? ""),
          mergeStateStatus: String(view.mergeStateStatus ?? ""),
          reviewRequests: (view.reviewRequests ?? [])
            .map((entry) => String(entry.login ?? entry.name ?? entry.slug ?? ""))
            .filter((name) => name.length > 0),
          checks,
          comments: mapComments(view.comments),
          reviews: (view.reviews ?? []).map((review) => ({
            author: String(review.author?.login ?? ""),
            state: String(review.state ?? ""),
            body: review.body,
            createdAt: String(review.submittedAt ?? ""),
          })),
          reviewThreads,
          files,
        },
      };
    },

    async commentPull({ repo, number, body }): Promise<{ ok: true }> {
      await gh(["pr", "comment", String(number), "-R", repo, "--body", body]);

      return { ok: true };
    },

    async threadRepos({ threadId }) {
      const thread = await api.sdk.threads.get({ threadId });
      const catalog = await discoverCatalogSnapshot();

      return {
        repos: (catalog.projectRepos.get(thread.projectId) ?? []).filter(
          (repo) => !isExcludedRepo(repo),
        ),
      };
    },

    async pullForThread({ threadId }) {
      let environmentId: string | null = null;

      try {
        const thread = await api.sdk.threads.get({ threadId });

        if (thread?.environmentId) {
          environmentId = thread.environmentId;

          const result = await api.sdk.environments.pullRequest({
            environmentId: thread.environmentId,
          });

          const url = result.outcome === "available" ? result.pullRequest.url : null;

          const match =
            url !== null ? url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/) : null;

          if (match !== null) {
            return {
              pull: {
                repo: match[1],
                number: Number(match[2]),
                environmentId,
              },
            };
          }
        }
      } catch {}

      const links = await listAllLinks();

      for (const [key, threadLinks] of Object.entries(links)) {
        const match = key.match(/^pr:([\w.-]+\/[\w.-]+)#(\d+)$/);

        if (match === null) continue;

        if (threadLinks.some((link) => link.threadId === threadId)) {
          return {
            pull: {
              repo: match[1],
              number: Number(match[2]),
              environmentId,
            },
          };
        }
      }

      return { pull: null };
    },

    async commentIssue({ repo, number, body }): Promise<{ ok: true }> {
      await gh(["issue", "comment", String(number), "-R", repo, "--body", body]);

      return { ok: true };
    },

    async createIssue(input) {
      const body = input.body ?? "";

      const stdout = await gh([
        "issue",
        "create",
        "-R",
        input.repo,
        "--title",
        input.title,
        "--body",
        body,
      ]);

      const match = stdout.trim().match(/\/issues\/(\d+)\s*$/);
      const number = match !== null ? Number(match[1]) : null;

      try {
        const fetched = await fetchRepoItems(gh, input.repo, await getViewer());
        await rememberRepoAlias(input.repo, fetched.repo);

        if (!isExcludedRepo(input.repo)) replaceRepoRows(fetched.repo, fetched.items, input.repo);
        invalidateRepoCatalog();
        api.realtime.publish("data-changed", {});
      } catch {}

      return { number, url: stdout.trim() };
    },

    async startWork({ repo, number }) {
      return await spawnOnItem("issue", repo, number);
    },

    async startReview({ repo, number, focus }) {
      if (focus) {
        if ((await selectedConnection()) !== "personal")
          throw new Error("Focused reviews require personal GitHub access.");
        await checkRevision({ repo, number, head: focus.head }, (args) =>
          gh(args, 30000, undefined, "personal"),
        );
      }

      return await spawnOnItem("pr", repo, number, focus);
    },

    async listLinks() {
      return { links: await listAllLinks() };
    },

    async autoSolveClaimStart(input, context) {
      return autoSolveForCaller(context).launches.beforeHome(input);
    },
    async githubLaunch(input, context) {
      const caller = context.experimental_caller;

      if (
        caller.kind !== "plugin" ||
        (caller.pluginId !== "automations" && caller.pluginId !== "tasks")
      )
        throw new Error("A protected investigation is required.");

      return autoSolve.launches.protectedLaunch(caller.pluginId, input, launchReader(context));
    },
    async githubLaunchStatus({ repo, number, head }, context) {
      const launches = autoSolve.launches;

      if (!launches.claims.current(repo, number, head)) return null;
      await launches.reconcile();
      const claim = launches.claims.current(repo, number, head);

      return claim ? launches.view(claim, launchReader(context)) : null;
    },
    async autoSolveAuthorize(input, context) {
      return await autoSolveForCaller(context).authorize(input);
    },

    async autoSolveStart(input, context) {
      return await autoSolveForCaller(context).start(input);
    },

    autoSolveInspect(input, context) {
      return autoSolveForCaller(context).inspect(input);
    },

    autoSolveCancel(input, context) {
      const workflow = autoSolveForCaller(context, true);

      return context.experimental_caller.kind === "client"
        ? workflow.requestStop(input, () => autoSolveForCaller(context, true))
        : workflow.cancel(input);
    },

    autoSolveLog(input, context) {
      return autoSolveForCaller(context).log(input, input.cursor, input.limit);
    },

    async autoSolveCheckNow({ instanceId }, context) {
      return await autoSolveForCaller(context, true).checkNow(instanceId, () =>
        autoSolveForCaller(context, true),
      );
    },
  });

  function mentionItems(kind: "issue" | "pr", query: string) {
    return listCachedItems({ kind, query, state: "open", includeBody: false, limit: 8 }).map(
      (item) => ({
        id: `${item.repo}#${item.number}`,
        title: `#${item.number} ${item.title}`,
        subtitle: item.repo,
      }),
    );
  }

  function parseMentionId(itemId: string) {
    const match = itemId.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);

    if (match === null) throw new Error(`malformed mention id "${itemId}"`);

    return { repo: match[1], number: Number(match[2]) };
  }

  function formatMentionBody(
    noun: string,
    repo: string,
    number: number,
    fields: { title: string; state: string; author: string; url: string; body: string },
    footer?: string,
  ) {
    const lines = [
      `# GitHub ${noun} ${repo}#${number}: ${fields.title}`,
      "",
      `State: ${fields.state} · Author: ${fields.author}`,
      `URL: ${fields.url}`,
      "",
      fields.body.length > 0 ? fields.body : "(no description)",
    ];

    if (footer !== undefined) lines.push("", footer);

    return { context: lines.join("\n") };
  }

  async function mentionContext(
    kind: "issue" | "pr",
    itemId: string,
  ): Promise<{ context: string }> {
    const { repo, number } = parseMentionId(itemId);
    const noun = kind === "pr" ? "pull request" : "issue";

    try {
      const raw = await gh(
        [kind, "view", String(number), "-R", repo, "--json", "number,title,body,state,author,url"],
        15_000,
      );

      const detail = ghListEntrySchema.parse(JSON.parse(raw));

      return formatMentionBody(
        noun,
        repo,
        number,
        {
          title: String(detail.title ?? ""),
          state: String(detail.state ?? ""),
          author: String(detail.author?.login ?? ""),
          url: String(detail.url ?? ""),
          body: detail.body,
        },
        `For full comments/diff run: gh ${kind} view ${number} -R ${repo} --comments`,
      );
    } catch (error) {
      const cached = getCachedItem(kind, repo, number);

      if (cached === null) throw error instanceof Error ? error : new Error(String(error));

      return formatMentionBody(noun, repo, number, cached);
    }
  }

  for (const [id, label] of [
    ["issue", "GitHub issues"],
    ["pr", "GitHub pull requests"],
  ] as const) {
    api.ui.registerMentionProvider({
      id,
      label,
      triggers: ["@", "#"],
      search: ({ query }) => mentionItems(id, query),
      resolve: (itemId) => mentionContext(id, itemId),
    });
  }

  async function guarded(run: () => Promise<PluginCliResult>): Promise<PluginCliResult> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof PluginCliError) throw error;
      throw new PluginCliError(errorMessage(error));
    }
  }

  function cachedItemSummary(item: CachedItem) {
    return {
      repo: item.repo,
      number: item.number,
      kind: item.kind,
      state: item.state,
      title: item.title,
      author: item.author,
      labels: item.labels,
      assignees: item.assignees,
      url: item.url,
      updatedAt: item.updatedAt,
      pullReview: item.pullReview,
      pullMerge: item.pullMerge,
      ...storedMetaSchema.parse(item),
    };
  }

  function listCachedItemsCommand(kind: "issue" | "pr") {
    return cliCommand({
      summary: kind === "pr" ? "List cached open pull requests" : "List cached open issues",
      description:
        "Reads the local cache only; run `omnyo workspace-github sync` to refresh it from GitHub.",
      positionals: [
        {
          name: "repo",
          description: "Limit the listing to one owner/repo; omit for every tracked repository",
        },
      ],
      options: {
        json: {
          type: "boolean",
          description: "Emit the cached rows as JSON instead of a text table",
        },
      },
      run(input) {
        return guarded(async () => {
          const repo = requireRepoName(input.positionals.repo);

          const items = listCachedItems({
            kind,
            repo,
            state: "open",
            includeBody: false,
          });

          if (input.options.json) {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                ok: true,
                items: items.map(cachedItemSummary),
              }),
            };
          }

          if (items.length === 0) {
            return {
              exitCode: 0,
              stdout: "Nothing cached. Run `omnyo workspace-github sync` first.",
            };
          }

          return {
            exitCode: 0,
            stdout: items
              .map((item) => `${item.repo}#${item.number}\t[${item.state}]\t${item.title}`)
              .join("\n"),
          };
        });
      },
    });
  }

  api.cli.register(
    defineCli({
      name: "workspace-github",
      summary: "Browse tracked GitHub repos, issues, and PRs",
      description:
        "Tracked repositories come from attached projects' GitHub remotes plus the extraRepos setting.",
      commands: {
        repos: cliCommand({
          summary: "List tracked repositories",
          options: {
            json: {
              type: "boolean",
              description:
                "Emit the repositories as JSON, including extraRepos entries that were ignored",
            },
          },
          run(input) {
            return guarded(async () => {
              const catalog = await discoverCatalogSnapshot(true);
              const repos = catalog.repos.filter(({ repo }) => !isExcludedRepo(repo));

              const warning =
                catalog.ignoredExtraRepos.length > 0
                  ? {
                      stderr: `${describeIgnoredExtraRepos(catalog.ignoredExtraRepos)}\n`,
                    }
                  : {};

              if (input.options.json) {
                return {
                  exitCode: 0,
                  stdout: JSON.stringify({
                    ok: true,
                    repos,
                    ignoredExtraRepos: catalog.ignoredExtraRepos,
                  }),
                  ...warning,
                };
              }

              if (repos.length === 0) {
                return {
                  exitCode: 0,
                  stdout:
                    "No tracked repos. Attach a project with a GitHub remote or set extraRepos.",
                  ...warning,
                };
              }

              return {
                exitCode: 0,
                stdout: repos
                  .map(
                    (entry) =>
                      `${entry.repo}${entry.projectId !== null ? `\t(${entry.projectId})` : ""}`,
                  )
                  .join("\n"),
                ...warning,
              };
            });
          },
        }),
        issues: listCachedItemsCommand("issue"),
        prs: listCachedItemsCommand("pr"),
        sync: cliCommand({
          summary: "Refresh the cache from GitHub now",
          options: {
            json: {
              type: "boolean",
              description: "Emit the refreshed repo and item counts as JSON",
            },
          },
          run(input) {
            return guarded(async () => {
              const { repos, items } = await syncAll(undefined, { manual: true });

              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ ok: true, repos, items })
                  : `Synced ${items} item(s) across ${repos} repo(s).`,
              };
            });
          },
        }),
      },
    }),
  );
}
