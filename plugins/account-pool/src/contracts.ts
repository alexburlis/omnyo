import { z } from "zod";

export const DEFAULT_ACCOUNT_POOL_CONFIG = {
  anthropicUpstreamBaseUrl: "https://api.anthropic.com",
  codexUpstreamBaseUrl: "https://chatgpt.com/backend-api/codex",
  switchThreshold: 0.98,
  parentMode: "proxy" as const,
};

const httpUrlSchema = z.string().refine((value) => {
  try {
    const protocol = new URL(value).protocol;

    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}, "Must be an HTTP or HTTPS URL.");

const switchThresholdSchema = z
  .number()
  .positive("Must be greater than 0.")
  .max(1, "Must be at most 1.");

export const parentModeSchema = z.enum(["proxy", "isolate"]);

export const accountPoolConfigSchema = z
  .object({
    anthropicUpstreamBaseUrl: httpUrlSchema.default(
      DEFAULT_ACCOUNT_POOL_CONFIG.anthropicUpstreamBaseUrl,
    ),
    codexUpstreamBaseUrl: httpUrlSchema.default(
      DEFAULT_ACCOUNT_POOL_CONFIG.codexUpstreamBaseUrl,
    ),
    switchThreshold: switchThresholdSchema.default(
      DEFAULT_ACCOUNT_POOL_CONFIG.switchThreshold,
    ),
    parentMode: parentModeSchema.default(
      DEFAULT_ACCOUNT_POOL_CONFIG.parentMode,
    ),
  })
  .strict();

export type AccountPoolConfig = z.infer<typeof accountPoolConfigSchema>;

export const accountPoolConfigSetInputSchema = z
  .object({
    anthropicUpstreamBaseUrl: httpUrlSchema.optional(),
    codexUpstreamBaseUrl: httpUrlSchema.optional(),
    switchThreshold: switchThresholdSchema.optional(),
    parentMode: parentModeSchema.optional(),
  })
  .strict();

export const poolAvailabilitySchema = z
  .object({ claude: z.boolean(), codex: z.boolean() })
  .strict();

export type PoolAvailability = z.infer<typeof poolAvailabilitySchema>;

export const UNAVAILABLE_POOL: PoolAvailability = {
  claude: false,
  codex: false,
};

export type AccountPoolConfigSetInput = z.infer<
  typeof accountPoolConfigSetInputSchema
>;

export interface AccountPoolConfigController {
  get: () => AccountPoolConfig;
  set: (input: AccountPoolConfigSetInput) => Promise<AccountPoolConfig>;
}

export const providerSchema = z.enum(["claude", "codex"]);

export type PoolProvider = z.infer<typeof providerSchema>;

export const accountKindSchema = z.enum(["oauth", "api-key"]);

export const modelFamilySchema = z.enum([
  "fable",
  "sonnet",
  "opus",
  "haiku",
  "other",
]);

export type ModelFamily = z.infer<typeof modelFamilySchema>;

export const familyQuotaSchema = z
  .object({
    utilization: z.number().nullable(),
    resetAt: z.number().int().nullable(),
    status: z.string().nullable(),
    observedAt: z.number().int(),
    source: z.enum(["header", "usage"]),
  })
  .strict();

export type FamilyQuota = z.infer<typeof familyQuotaSchema>;

export const familyWeeklySchema = z
  .object({
    fable: familyQuotaSchema.nullable(),
    sonnet: familyQuotaSchema.nullable(),
    opus: familyQuotaSchema.nullable(),
    haiku: familyQuotaSchema.nullable(),
    other: familyQuotaSchema.nullable(),
  })
  .strict();

export type FamilyWeekly = z.infer<typeof familyWeeklySchema>;

export const EMPTY_FAMILY_WEEKLY: FamilyWeekly = {
  fable: null,
  sonnet: null,
  opus: null,
  haiku: null,
  other: null,
};

export const limitWindowSlotSchema = z.enum(["primary", "secondary"]);

export type LimitWindowSlot = z.infer<typeof limitWindowSlotSchema>;

export const limitWindowSchema = z
  .object({
    slot: limitWindowSlotSchema,
    windowMinutes: z.number().int().positive().nullable(),
    ...familyQuotaSchema.shape,
  })
  .strict();

export type LimitWindow = z.infer<typeof limitWindowSchema>;

export const accountSchema = z
  .object({
    id: z.string().uuid(),
    ownerUserId: z.string().min(1).default("local-owner"),
    audience: z
      .enum(["personal", "restricted", "workspace"])
      .default("personal"),
    allowedUserIds: z.array(z.string().min(1)).default([]),
    provider: providerSchema,
    kind: accountKindSchema,
    label: z.string().min(1),
    email: z.string().email().nullable(),
    accountUuid: z.string().uuid().nullable().default(null),
    codexAccountId: z.string().min(1).optional(),
    subscriptionType: z.string().nullable(),
    rateLimitTier: z.string().nullable(),
    enabled: z.boolean(),
    priority: z.number().int(),
    createdAt: z.number().int().nonnegative(),
    lastUsedAt: z.number().int().nonnegative().nullable().default(null),
    lastUsedHostId: z.string().min(1).nullable().default(null),
  })
  .strict();

export type Account = z.infer<typeof accountSchema>;

export function canUseAccount(
  account: Pick<Account, "ownerUserId" | "audience" | "allowedUserIds">,
  actorUserId: string,
): boolean {
  return (
    account.ownerUserId === actorUserId ||
    account.audience === "workspace" ||
    (account.audience === "restricted" &&
      account.allowedUserIds.includes(actorUserId))
  );
}

export const CLAUDE_POOL_LOGIN_RETIRED =
  "Claude subscription sign-in in Account Pooler has been retired. Sign in directly in Claude Code or add an Anthropic API key.";

export const CLAUDE_POOL_THREAD_RETIRED =
  "This conversation used an older Claude account pool. Use Account Pooler bypass for this thread to sign in directly through Claude Code, or start a new conversation to use a pooled Anthropic API key.";

export function isLegacyClaudeAccount(
  account: Pick<Account, "provider" | "kind">,
): boolean {
  return account.provider === "claude" && account.kind === "oauth";
}

export const oauthSecretSchema = z
  .object({
    kind: z.literal("oauth"),
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: z.number().int().positive().nullable(),
    idToken: z.string().min(1).optional(),
  })
  .strict();

export const apiKeySecretSchema = z
  .object({
    kind: z.literal("api-key"),
    apiKey: z.string().min(1),
  })
  .strict();

export const accountSecretSchema = z.discriminatedUnion("kind", [
  oauthSecretSchema,
  apiKeySecretSchema,
]);

export type AccountSecret = z.infer<typeof accountSecretSchema>;

export const creditBalanceSchema = z.discriminatedUnion("unit", [
  z
    .object({ unit: z.literal("points"), amount: z.number().nonnegative() })
    .strict(),
  z
    .object({
      unit: z.literal("currency"),
      amount: z.number().nonnegative(),
      currency: z.string().regex(/^[A-Z]{3}$/),
    })
    .strict(),
]);

export const extraUsageSchema = z
  .object({
    status: z.enum(["allowed", "rejected"]),
    hasCredits: z.boolean().nullable().default(null),
    unlimited: z.boolean().nullable().default(null),
    creditBalance: creditBalanceSchema.nullable().optional(),
    observedAt: z.number().int(),
    source: z.enum(["header", "usage"]),
  })
  .strict();

const quotaFieldsShape = {
  usageRestriction: z
    .object({ reason: z.string().min(1), resetAt: z.number().int().nullable() })
    .strict()
    .nullable(),
  extraUsage: extraUsageSchema.nullable(),
  fiveHourUtilization: z.number().nullable(),
  fiveHourResetAt: z.number().int().nullable(),
  fiveHourStatus: z.string().nullable(),
  sevenDayUtilization: z.number().nullable(),
  sevenDayResetAt: z.number().int().nullable(),
  sevenDayStatus: z.string().nullable(),
  representativeClaim: z.string().nullable(),
  familyWeekly: familyWeeklySchema,
  limitWindows: z.array(limitWindowSchema),
  observedAt: z.number().int().nullable(),
  heldUntil: z.number().int().nullable(),
  error: z.string().nullable(),
};

export const quotaSchema = z
  .object({
    accountId: z.string().uuid(),
    ...quotaFieldsShape,
  })
  .strict();

export type AccountQuota = z.infer<typeof quotaSchema>;

export const modelRejectionSchema = z
  .object({
    accountId: z.string().uuid(),
    model: z.string().min(1),
    plan: z.string().nullable(),
    observedAt: z.number().int(),
  })
  .strict();

export type ModelRejection = z.infer<typeof modelRejectionSchema>;

export const incompatibleModelSchema = modelRejectionSchema
  .omit({ accountId: true })
  .strict();

export const predictionRejectionSchema = modelRejectionSchema
  .omit({ model: true })
  .strict();

export type PredictionRejection = z.infer<typeof predictionRejectionSchema>;

export const modelCatalogSummarySchema = z
  .object({
    plan: z.string().nullable(),
    clientVersion: z.string().nullable(),
    fetchedAt: z.number().int(),
    models: z.array(z.string().min(1)),
  })
  .strict();

export type ModelCatalogSummary = z.infer<typeof modelCatalogSummarySchema>;

export const accountSummarySchema = accountSchema.extend({
  lastUsedHostName: z.string().min(1).nullable(),
  ...quotaFieldsShape,
  incompatibleModels: z.array(incompatibleModelSchema).default([]),
  modelCatalog: modelCatalogSummarySchema.nullable().default(null),
  composerPredictionsDisabled: predictionRejectionSchema
    .omit({ accountId: true })
    .strict()
    .nullable()
    .default(null),
  inFlight: z.number().int().nonnegative(),
  status: z.enum(["disabled", "ready", "held", "exhausted", "error"]),
});

export type StoredAccountSummary = z.output<typeof accountSummarySchema>;

export type AccountSummary = Omit<
  StoredAccountSummary,
  "ownerUserId" | "audience" | "allowedUserIds"
> &
  Pick<
    z.input<typeof accountSchema>,
    "ownerUserId" | "audience" | "allowedUserIds"
  >;

export const hubTokenSummarySchema = z
  .object({
    hostId: z.string().min(1),
    hostName: z.string().min(1).nullable(),
    mintedAt: z.number().int().nonnegative(),
    lastUsedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();

export type HubTokenSummary = z.infer<typeof hubTokenSummarySchema>;

export const routedThreadStatusSchema = z
  .object({
    threadId: z.string().min(1),
    hostId: z.string().min(1),
    hostName: z.string().min(1).nullable(),
    routedAt: z.number().int().nonnegative(),
    localClaudeStatus: z.enum(["unauthenticated", "expired", "proxied"]),
  })
  .strict();

export type RoutedThreadStatus = z.infer<typeof routedThreadStatusSchema>;

export const statusSchema = z
  .object({
    route: z.string(),
    enabledAccountCount: z.number().int().nonnegative(),
    inFlight: z.number().int().nonnegative(),
    accepting: z.boolean(),
    hosts: z.array(hubTokenSummarySchema),
    accounts: z.array(accountSummarySchema),
    routing: z.object({ claude: z.boolean(), codex: z.boolean() }).strict(),
    parent: z
      .object({
        baseUrl: z.string(),
        mode: parentModeSchema,
        availability: poolAvailabilitySchema,
      })
      .strict()
      .nullable(),
  })
  .strict();

export type StoredPoolStatus = z.output<typeof statusSchema>;

export type PoolStatus = Omit<StoredPoolStatus, "accounts"> & {
  accounts: AccountSummary[];
};

export const routedThreadStatusListSchema = z.array(routedThreadStatusSchema);

export const statusReportSchema = statusSchema
  .extend({ routedThreadsWithoutLocalLogin: routedThreadStatusListSchema })
  .strict();

export type PoolStatusReport = Omit<
  z.output<typeof statusReportSchema>,
  "accounts"
> & { accounts: AccountSummary[] };

export const accountAddInputSchema = z
  .object({
    provider: providerSchema,
    audience: accountSchema.shape.audience.optional(),
    allowedUserIds: accountSchema.shape.allowedUserIds.optional(),
    apiKey: z
      .string()
      .trim()
      .min(1)
      .regex(/^[\x21-\x7e]+$/u, "Enter an API key without spaces."),
    label: z.string().min(1).nullable(),
    priority: z.number().int(),
  })
  .strict();

export type AccountAddInput = z.infer<typeof accountAddInputSchema>;

export const loginTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("add"),
      label: z.string().min(1).nullable(),
      priority: z.number().int(),
    })
    .strict(),
  z
    .object({ kind: z.literal("relogin"), accountId: z.string().uuid() })
    .strict(),
]);

export type LoginTarget = z.infer<typeof loginTargetSchema>;

export const codexLoginStartSchema = z
  .object({
    sessionId: z.string().uuid(),
    verificationUri: z.string().url(),
    userCode: z.string().min(1),
    expiresAt: z.number().int().positive(),
    intervalMs: z.number().int().positive(),
  })
  .strict();

export const codexLoginPollInputSchema = z
  .object({ sessionId: z.string().uuid() })
  .strict();

export const codexLoginCancelSchema = z
  .object({ cancelled: z.boolean() })
  .strict();

export const codexLoginPollSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }).strict(),
  z
    .object({ status: z.literal("complete"), account: accountSummarySchema })
    .strict(),
  z.object({ status: z.literal("error"), message: z.string().min(1) }).strict(),
]);

export const accountIdInputSchema = z
  .object({ id: z.string().uuid() })
  .strict();

export const accountAccessInputSchema = z
  .object({
    accountId: z.string().uuid(),
    audience: accountSchema.shape.audience,
    allowedUserIds: accountSchema.shape.allowedUserIds,
  })
  .strict();

export const accountPriorityInputSchema = z
  .object({ accountId: z.string().uuid(), priority: z.number().int() })
  .strict();

export const accountReorderInputSchema = z
  .object({
    provider: providerSchema,
    accountIds: z.array(z.string().uuid()).min(1),
  })
  .strict();

export const routingSetInputSchema = z
  .object({ provider: providerSchema, enabled: z.boolean() })
  .strict();

export const tokenRotateInputSchema = z
  .object({ machine: z.string().min(1) })
  .strict();

export const bypassInputSchema = z
  .object({ threadId: z.string().min(1), bypassed: z.boolean() })
  .strict();
