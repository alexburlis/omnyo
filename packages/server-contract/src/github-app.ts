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
