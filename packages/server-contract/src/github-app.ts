import { z } from "zod";

export const gitHubAppRepositorySchema = z
  .string()
  .max(140)
  .regex(/^[a-z\d](?:[a-z\d-]{0,38})\/(?!\.{1,2}$)[\w.][\w.-]{0,99}$/iu);

export const gitHubAppRepositoriesSchema = z
  .array(gitHubAppRepositorySchema)
  .min(1)
  .max(100);

export const gitHubAppOperationSchema = z.enum([
  "pr-read",
  "git-retention-read",
  "deployments-read",
  "discovery",
  "publish",
  "bot-branch",
  "bot-draft",
  "merge",
  "clone",
]);

export const gitHubAppTokenRequestSchema = z
  .object({
    repository: gitHubAppRepositorySchema,
    operation: gitHubAppOperationSchema,
    runId: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[a-z\d_:/.-]+$/iu),
  })
  .strict();

export const gitHubAppIdSchema = z.string().regex(/^[1-9]\d{0,15}$/u);

export const gitHubAppSlugSchema = z
  .string()
  .max(100)
  .regex(/^[a-z\d]+(?:-[a-z\d]+)*$/u);

export const gitHubAppTokenSchema = z.object({
  token: z.string().min(1),
  expiresAt: z.iso.datetime({ offset: true }),
  appId: gitHubAppIdSchema,
  appSlug: gitHubAppSlugSchema,
  installationId: z.int().positive().optional(),
  repositoryId: z.int().positive().optional(),
});

export const gitHubAppRelayStatusSchema = z.object({
  connected: z.boolean(),
  repositories: z.array(gitHubAppRepositorySchema),
  appSlug: gitHubAppSlugSchema.nullable(),
});

export const gitHubAppStatusSchema = gitHubAppRelayStatusSchema.extend({
  mode: z.enum(["relay", "custom", "none"]),
  personalFallbackAllowed: z.boolean(),
});

export const gitHubCustomAppSchema = z
  .object({
    appId: gitHubAppIdSchema,
    appSlug: gitHubAppSlugSchema,
    installationId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    repositories: gitHubAppRepositoriesSchema,
    privateKey: z.string().min(1).max(32_768),
  })
  .strict();

export type GitHubAppOperation = z.infer<typeof gitHubAppOperationSchema>;

export type GitHubAppTokenRequest = z.infer<typeof gitHubAppTokenRequestSchema>;

export type GitHubAppToken = z.infer<typeof gitHubAppTokenSchema>;

export type GitHubAppStatus = z.infer<typeof gitHubAppStatusSchema>;

export type GitHubCustomApp = z.infer<typeof gitHubCustomAppSchema>;

const position = z.number().int().nonnegative().safe();

const id = position.positive();

export const gitHubWakeCursorSchema = z
  .strictObject({
    streamId: z
      .string()
      .regex(/^[0-9]+:[0-9]+:[0-9a-f]{32}$/u)
      .max(80),
    scopeId: z.string().regex(/^[0-9a-f]{64}$/u),
    after: position,
    highWater: position,
  })
  .refine((value) => value.after <= value.highWater);

export const gitHubWakeSignalSchema = z.object({
  repositoryId: id.optional(),
  number: id.optional(),
  headSha: z
    .string()
    .regex(/^[a-f0-9]{40,64}$/u)
    .optional(),
  deploymentId: id.optional(),
  commentId: id.optional(),
  reviewId: id.optional(),
  workflowRunId: id.optional(),
  runAttempt: id.optional(),
});

export const gitHubWakePageSchema = z
  .strictObject({
    streamId: gitHubWakeCursorSchema.shape.streamId,
    scopeId: gitHubWakeCursorSchema.shape.scopeId,
    nextCursor: position,
    highWater: position,
    verifiedUntil: id,
    reconcileRequired: z.boolean(),
    events: z
      .array(
        gitHubWakeSignalSchema
          .extend({
            sequence: id,
            event: z.enum([
              "installation",
              "installation_repositories",
              "pull_request",
              "pull_request_review",
              "pull_request_review_comment",
              "issues",
              "issue_comment",
              "push",
              "check_run",
              "check_suite",
              "status",
              "deployment",
              "deployment_status",
              "repository",
              "workflow_run",
            ]),
            action: z
              .string()
              .max(100)
              .regex(/^[a-z0-9_]+$/u),
            repository: gitHubAppRepositorySchema.nullable(),
          })
          .strict(),
      )
      .max(100),
  })
  .refine(
    (page) =>
      page.nextCursor <= page.highWater &&
      page.events.every(
        (event, index) =>
          event.sequence <= page.nextCursor &&
          event.sequence > (page.events[index - 1]?.sequence ?? 0),
      ),
  );

export type GitHubWakeCursor = z.infer<typeof gitHubWakeCursorSchema>;

export type GitHubWakePage = z.infer<typeof gitHubWakePageSchema>;
