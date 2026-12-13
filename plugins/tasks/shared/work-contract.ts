import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { workFields } from "./publication";
import { WORK_STAGES } from "../work/stage";

export const workRepoSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u)
  .transform((repo) => repo.toLowerCase());

export const workMemberSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  githubLogin: z.string().nullable(),
});

export const workPullRequestSchema = z.object({
  repo: z.string(),
  number: z.number().int().positive(),
  url: z.string().url(),
  title: z.string().nullable(),
  state: z.enum(["open", "draft", "merged", "closed", "unknown"]),
  checks: z.object({
    state: z.enum(["passing", "failing", "pending", "none", "unknown"]),
    failed: z.number().int().nonnegative().nullable(),
    total: z.number().int().nonnegative().nullable(),
  }),
  headRef: z.string().nullable(),
  baseRef: z.string().nullable(),
  mergedAt: z.string().nullable(),
  mergeCommitSha: z.string().nullable().optional(),
  reviewSummary: z
    .object({
      submitted: z
        .array(
          z.object({
            id: z.string(),
            state: z.string(),
            submittedAt: z.string().nullable(),
            url: z.string(),
          }),
        )
        .nullable(),
      unresolved: z.array(z.string()).nullable(),
      threadsComplete: z.boolean(),
      requestsComplete: z.boolean(),
    })
    .nullable()
    .optional(),
  reviewDecision: z.string().nullable(),
  fetchedAt: z.string().nullable(),
  fetchError: z.string().nullable(),
  access: z.enum(["approved", "not_approved"]),
  reviewRequests: z.array(
    z.object({
      kind: z.enum(["user", "team"]),
      login: z.string(),
      requestedAt: z.string().nullable(),
    }),
  ),
});

const repositorySchema = z.object({
  repo: z.string(),
  reason: z.enum(["owner_link", "deploy_source", "owner_approved"]),
  approvedAt: z.string(),
});

const capabilitiesSchema = z.object({
  manageProjects: z.boolean(),
  managePresets: z.boolean(),
  delegate: z.boolean(),
  configureDeploySources: z.boolean(),
  uploadAttachments: z.boolean(),
  manageMilestones: z.boolean(),
});

export const workSessionSchema = z.object({
  currentUser: workMemberSchema.extend({
    role: z.enum(["owner", "admin", "member"]),
  }),
  members: z.array(workMemberSchema),
  capabilities: capabilitiesSchema,
  github: z.object({
    status: z.enum(["ready", "gh_missing", "gh_signed_out", "error"]),
    message: z.string().nullable(),
    checkedAt: z.string().nullable(),
  }),
});

export const workDeploySourceInputSchema = z
  .object({
    repo: workRepoSchema,
    environment: z.string().trim().min(1).max(255),
  })
  .strict();

export const workDeploySourceSchema = z.object({
  projectId: z.string(),
  provider: z.literal("github-deployments"),
  repo: z.string(),
  environment: z.string(),
  setByUserId: z.string(),
  setAt: z.string(),
  lastCheckedAt: z.string().nullable(),
  lastError: z.string().nullable(),
});

export const deploySourceCheckSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    environments: z.array(z.string()),
    latest: z.object({ state: z.string(), createdAt: z.string() }).nullable(),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["gh_unavailable", "not_found", "no_environment", "error"]),
    message: z.string(),
  }),
]);

export const WORK_VIEWS = [
  "all",
  "needs_review",
  "in_progress",
  "in_review",
  "merged",
  "live",
  "backlog",
  "everything",
] as const;

const workStageSchema = z.enum(WORK_STAGES);

/** How far back Merged and Live reach, in days; `null` reaches back to the start. */
export const WORK_WINDOW_DAYS = [7, 30, null] as const;

const workWindowDaysSchema = z.union([z.literal(7), z.literal(30), z.null()]);

const workWhoSchema = z.enum(["me", "everyone"]);

export const workLedgerFiltersSchema = z
  .object({
    who: workWhoSchema,
    view: z.enum(WORK_VIEWS),
    projectId: z.string().nullable(),
    appProjectId: z.string().nullable(),
    milestoneId: z.string().nullable().optional(),
    /** Ignored when `stages` is given. */
    earlierStages: z.boolean(),
    /** Only items in these stages, inside the view's own rule; replaces `earlierStages`. */
    stages: z.array(workStageSchema).optional(),
    /** Replaces the 7-day Merged and Live cutoff; `null` drops the cutoff. */
    windowDays: workWindowDaysSchema.optional(),
  })
  .strict();

const workPrimaryPullRequestSchema = workPullRequestSchema.pick({
  repo: true,
  number: true,
  url: true,
  state: true,
  checks: true,
  baseRef: true,
  mergedAt: true,
  fetchError: true,
  access: true,
});

const workItemSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  projectPrefix: z.string(),
  projectColor: z.string(),
  appProjectId: z.string().nullable(),
  milestone: z.object({ id: z.string(), name: z.string() }).nullable(),
  priority: z.enum(["urgent", "high", "medium", "low", "none"]),
  status: z.enum([
    "backlog",
    "todo",
    "in_progress",
    "in_review",
    "done",
    "canceled",
  ]),
  statusSource: z.enum(["manual", "derived"]),
  stage: workStageSchema,
  stageAt: z.string().nullable(),
  updatedAt: z.string(),
  owner: workMemberSchema
    .pick({ userId: true, displayName: true, avatarUrl: true })
    .nullable(),
  creatorUserId: z.string(),
  delegate: z
    .object({
      providerId: z.string().nullable(),
      threadId: z.string(),
      running: z.boolean(),
      statusKnown: z.boolean(),
    })
    .nullable(),
  chats: z.object({
    count: z.number(),
    running: z.boolean(),
    unknown: z.boolean(),
  }),
  branch: z.object({ name: z.string(), seenAt: z.string() }).nullable(),
  pullRequest: workPrimaryPullRequestSchema.nullable(),
  pullRequestCount: z.number(),
  deploy: z.object({
    state: z.enum([
      "not_applicable",
      "no_source",
      "not_released",
      "live",
      "unavailable",
    ]),
    environment: z.string().nullable(),
    label: z.string().nullable(),
    url: z.string().nullable(),
    liveAt: z.string().nullable(),
  }),
  needsReview: z
    .object({
      repo: z.string(),
      number: z.number(),
      url: z.string(),
      requestedAt: z.string().nullable(),
    })
    .nullable(),
});

const workDeployCoordinatesSchema = z.object({
  repo: z.string(),
  environment: z.string(),
});

export const workHistory = z.array(
  z.object({
    actor: z.string(),
    action: z.string(),
    at: z.string(),
    fields: workFields,
  }),
);

const workItemDetailSchema = workItemSchema.extend({
  responsibility: z
    .object({
      bot: z.string().nullable(),
      human: z.string().nullable(),
      proposal: z.string().nullable(),
      pending: z.boolean(),
      resume: z.string().nullable(),
      history: workHistory,
    })
    .optional(),
  statusChangedAt: z.string().nullable().optional(),
  outstandingReviews: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        threadId: z.string().nullable(),
      }),
    )
    .optional(),
  deploySourceIssue: z.string().nullable().optional(),
  deploymentHistory: z
    .array(
      workDeployCoordinatesSchema.extend({
        number: z.int(),
        deploymentId: z.int(),
        mergeSha: z.string(),
        deploySha: z.string(),
        ancestry: z.enum(["exact", "descendant"]),
        deployedAt: z.string(),
        status: z.enum(["verified", "historical"]),
      }),
    )
    .optional(),
  description: z.string(),
  chats: z.array(
    z.object({
      threadId: z.string(),
      title: z.string(),
      providerId: z.string().nullable(),
      ownerUserId: z.string().nullable(),
      ownerName: z.string().nullable(),
      liveStatus: z.enum([
        "starting",
        "working",
        "idle",
        "completed",
        "failed",
      ]),
      statusKnown: z.boolean(),
      reportedAt: z.string().nullable(),
      canOpen: z.boolean(),
    }),
  ),
  pullRequests: z.array(workPullRequestSchema),
  deploys: z.array(
    workDeployCoordinatesSchema.extend({
      number: z.number(),
      state: z.enum(["pending", "live"]),
      label: z.string().nullable(),
      url: z.string().nullable(),
      liveAt: z.string().nullable(),
      checkedAt: z.string(),
      error: z.string().nullable(),
    }),
  ),
  deploySource: workDeployCoordinatesSchema.nullable(),
  lifecycleIndex: z.number().int().min(0).max(7),
  canDelete: z.boolean(),
});

const workLedgerSchema = z.object({
  items: z.array(workItemSchema),
  total: z.number(),
  truncated: z.boolean(),
  generatedAt: z.string(),
  deploySources: z.array(
    workDeployCoordinatesSchema.extend({
      projectId: z.string(),
      projectName: z.string().optional(),
    }),
  ),
  projectsWithoutDeploySource: z.array(
    z.object({
      projectId: z.string(),
      name: z.string(),
      suggestedRepo: z.string().optional(),
    }),
  ),
});

const workSummarySchema = z.object({
  counts: z.object({
    all: z.number(),
    needsReview: z.number(),
    inProgress: z.number(),
    inReview: z.number(),
    merged: z.number(),
    live: z.number(),
    backlog: z.number(),
    everything: z.number(),
  }),
  projects: z.array(
    z.object({
      projectId: z.string(),
      name: z.string(),
      prefix: z.string(),
      color: z.string(),
      count: z.number(),
      milestones: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          targetDate: z.string().nullable(),
          total: z.number().int().nonnegative(),
          done: z.number().int().nonnegative(),
        }),
      ),
    }),
  ),
});

export type WorkStage = z.infer<typeof workStageSchema>;

export type WorkView = (typeof WORK_VIEWS)[number];

export type WorkWindowDays = (typeof WORK_WINDOW_DAYS)[number];

export type WorkLedgerFilters = z.infer<typeof workLedgerFiltersSchema>;

export type WorkItem = z.infer<typeof workItemSchema>;

export type WorkItemDetail = z.infer<typeof workItemDetailSchema>;

export type WorkLedger = z.infer<typeof workLedgerSchema>;

export type WorkSummary = z.infer<typeof workSummarySchema>;

export const workReviewAttentionItemSchema = z.object({
  key: z.string(),
  repo: z.string(),
  number: z.number().int().positive(),
  url: z.string().url(),
  taskKey: z.string(),
  title: z.string(),
  appProjectId: z.string().nullable(),
  appProjectIds: z.array(z.string()),
  reviewerLogin: z.string(),
  observedOnly: z.boolean().optional(),
  requestedAt: z.string(),
  dismissed: z.boolean(),
});

export type WorkReviewAttentionItem = z.infer<
  typeof workReviewAttentionItemSchema
>;

export function createWorkRpcMethods<TaskSchema extends z.ZodType>(
  idSchema: z.ZodString,
  taskSchema: TaskSchema,
) {
  return defineRpcContract({
    workSession: { input: z.null(), output: workSessionSchema },
    listWorkReviewAttention: {
      input: z.object({}).strict(),
      output: z.object({ items: z.array(workReviewAttentionItemSchema) }),
    },
    dismissNeedsYou: {
      input: z
        .object({ key: z.string().min(1), requestedAt: z.string().min(1) })
        .strict(),
      output: z.object({ token: z.string().nullable() }),
    },
    restoreNeedsYou: {
      input: z
        .object({ key: z.string().min(1), token: z.string().min(1) })
        .strict(),
      output: z.object({ ok: z.literal(true) }),
    },
    setWorkStatusSource: {
      input: z
        .object({ taskId: idSchema, source: z.literal("derived") })
        .strict(),
      output: z.object({ task: taskSchema }),
    },
    linkPullRequest: {
      input: z.object({ taskId: idSchema, url: z.string() }).strict(),
      output: z.object({ pullRequest: workPullRequestSchema }),
    },
    unlinkPullRequest: {
      input: z
        .object({
          taskId: idSchema,
          repo: workRepoSchema,
          number: z.number().int().positive(),
        })
        .strict(),
      output: z.object({ unlinked: z.boolean() }),
    },
    refreshWorkEvidence: {
      input: z.object({ taskId: idSchema.nullable() }).strict(),
      output: z.object({
        refreshed: z.boolean(),
        reason: z.literal("rate_limited").nullable(),
        nextAllowedAt: z.string().nullable(),
      }),
    },
    approveWorkRepository: {
      input: z.object({ repo: workRepoSchema }).strict(),
      output: z.object({ repository: repositorySchema }),
    },
    setDeploySource: {
      input: z
        .object({
          projectId: idSchema,
          source: workDeploySourceInputSchema.nullable(),
        })
        .strict(),
      output: z.object({ source: workDeploySourceSchema.nullable() }),
    },
    checkDeploySource: {
      input: workDeploySourceInputSchema,
      output: deploySourceCheckSchema,
    },
    listDeployEnvironments: {
      input: z.object({ repo: workRepoSchema }).strict(),
      output: z.object({ environments: z.array(z.string()) }),
    },
    listWorkItems: { input: workLedgerFiltersSchema, output: workLedgerSchema },
    workSummary: {
      input: z
        .object({ who: workWhoSchema, appProjectId: z.string().nullable() })
        .strict(),
      output: workSummarySchema,
    },
    getWorkItem: {
      input: z.object({ taskKey: z.string().trim().min(1) }).strict(),
      output: z.object({ item: workItemDetailSchema }),
    },
  });
}

export type WorkMember = z.infer<typeof workMemberSchema>;

export type WorkPullRequest = z.infer<typeof workPullRequestSchema>;

export type WorkSession = z.infer<typeof workSessionSchema>;

export type DeploySourceCheck = z.infer<typeof deploySourceCheckSchema>;
