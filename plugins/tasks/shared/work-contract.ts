import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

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
});

export const workSessionSchema = z.object({
  currentUser: workMemberSchema.extend({ role: z.enum(["owner", "member"]) }),
  members: z.array(workMemberSchema),
  capabilities: capabilitiesSchema,
  github: z.object({
    status: z.enum(["ready", "gh_missing", "gh_signed_out", "error"]),
    message: z.string().nullable(),
    checkedAt: z.string().nullable(),
  }),
});

export function createWorkRpcMethods<TaskSchema extends z.ZodType>(
  idSchema: z.ZodString,
  taskSchema: TaskSchema,
) {
  return defineRpcContract({
    workSession: { input: z.null(), output: workSessionSchema },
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
  });
}

export type WorkMember = z.infer<typeof workMemberSchema>;

export type WorkPullRequest = z.infer<typeof workPullRequestSchema>;

export type WorkSession = z.infer<typeof workSessionSchema>;
