import { z } from "zod";

export const USAGE_CONSENT_VERSION = 1;

export const USER_ACTIVITY_HEADER = "x-omnyo-user-activity";

export const ANALYTICS_CONSENT_HEADER = "x-omnyo-analytics-consent";

export const USAGE_REQUEST_AGENT = "Omnyo-Usage/1";

export const USAGE_RAW_RETENTION_DAYS = 30;

export const usageProofSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const usageChoiceSchema = z.enum(["unset", "granted", "declined"]);

export const usageConsentSourceSchema = z.enum([
  "initial",
  "legacy-refusal",
  "settings",
  "onboarding",
  "cli",
  "sdk",
]);

export const usageConsentSchema = z
  .object({
    version: z.literal(1),
    count: usageChoiceSchema,
    product: usageChoiceSchema,
    countSource: usageConsentSourceSchema,
    productSource: usageConsentSourceSchema,
    noticeVersion: z.union([z.literal(0), z.literal(1)]),
  })
  .strict();

export const initialUsageConsent = {
  version: 1,
  count: "unset",
  product: "unset",
  countSource: "initial",
  productSource: "initial",
  noticeVersion: 0,
} satisfies z.infer<typeof usageConsentSchema>;

export const usageOnboardingStepSchema = z.enum([
  "account",
  "agent",
  "interface",
  "permissions",
  "spotlight",
  "projects",
  "chats",
  "browser",
  "storage",
  "plugins",
  "skills",
  "automations",
  "devices",
  "team-chat",
  "analytics",
]);

export const OFFICIAL_USAGE_PLUGIN_IDS = [
  "workspace-github",
  "sentry",
  "self-improvement",
  "canvas",
  "glance",
  "inline-ui",
  "inline-vis",
  "automations",
  "browser-automation",
  "team-chat",
  "skill-discovery",
  "state-machines",
  "pursue",
  "tidy",
  "stats",
  "local-voice",
  "chime-local",
  "chat-topics",
  "leftover-processes",
  "omnyo--runshelf",
  "project-actions",
  "connect",
  "account-pool",
  "custom-instructions",
  "drafts",
  "scheduled-send",
  "side-chat",
  "workflows",
  "agent-annotations",
  "concurrency-limit",
  "keep-awake",
  "pdf-preview",
  "provider-retry",
  "push-notifications",
  "secrets",
  "thread-list",
  "ask-user-question",
  "monaco-editor",
  "plugin-api-docs",
  "omnyo-account",
  "omnyo-guide",
  "omnyo--git",
  "omnyo--chat-importer",
  "omnyo--prompt-library",
  "omnyo--composer-predictions",
  "omnyo--account-usage",
  "omnyo--storage-retention",
  "omnyo--wait-sources",
  "omnyo--provider-usage",
  "omnyo--report-bug",
  "provider-codex",
  "provider-claude-code",
  "provider-pi",
  "omnyo--provider-acp-next",
  "environment-project-checkout",
  "environment-git-worktree",
  "environment-personal-workspace",
  "environment-temporary-copy",
  "environment-modal-sandbox",
  "simple-notes",
  "memory",
  "tasks",
  "theme-preview",
  "branch-tree",
  "chat-groups",
  "decisions",
  "smart-queues",
  "workdesk",
] as const;

const OFFICIAL_USAGE_PLUGIN_ID_SET = new Set<string>(OFFICIAL_USAGE_PLUGIN_IDS);

export const publicUsageListingSchema = z.enum(OFFICIAL_USAGE_PLUGIN_IDS);

export const pluginLifecycleTargetSchema = z.enum([
  ...OFFICIAL_USAGE_PLUGIN_IDS,
  "third_party",
]);

export type PluginLifecycleTarget = z.infer<typeof pluginLifecycleTargetSchema>;

export function normalizeOfficialPluginId(
  id: string | null | undefined,
): PluginLifecycleTarget {
  if (id && OFFICIAL_USAGE_PLUGIN_ID_SET.has(id)) {
    return id as z.infer<typeof publicUsageListingSchema>;
  }

  return "third_party";
}

export const productFeatureSchema = z.enum([
  "chat",
  "queued_message",
  "thread_fork",
  "thread_stop",
  "thread_compact",
  "thread_clear_context",
  "thread_retry",
  "thread_edit_message",
  "thread_pin",
  "thread_shelve",
  "thread_archive",
  "interaction_respond",
  "terminal",
  "project_create",
  "worktree",
  "voice_input",
  "file_attachment",
  "diff_patch",
  "machine_add",
  "plugin",
  "plugin_enable",
  "plugin_disable",
  "plugin_rpc",
  "theme_change",
  "keybinding_customize",
  "settings_update",
  "team_invite",
  "native_import",
  "customizer_pick",
  "customizer_submit",
  "command_palette",
  "split_view",
]);

export const productOperationSchema = z.enum([
  "new_chat",
  "message",
  "agent_sign_in",
  "thread_fork",
  "terminal_create",
  "project_create",
  "voice_transcribe",
  "plugin_install",
  "provider_cli_install",
  "native_import",
]);

export const productViewSchema = z.enum([
  "home",
  "thread",
  "settings_general",
  "settings_appearance",
  "settings_keyboard",
  "settings_providers",
  "settings_machines",
  "settings_projects",
  "settings_browser",
  "settings_updates",
  "settings_team",
  "settings_plugins",
  "plugins",
  "plugin_panel",
  "team_chat",
  "onboarding",
]);

export const CUSTOMIZER_PROMPT_MAX_CHARS = 2_000;

export const customizerRouteSchema = z.enum([
  "home",
  "thread",
  "settings",
  "plugins",
  "plugin_panel",
  "onboarding",
  "team_chat",
  "other",
]);

export const customizerElementTagSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/);

export const productUsageEventSchema = z.discriminatedUnion("event", [
  z
    .object({
      event: z.literal("activity"),
      properties: z.object({ first: z.boolean() }).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("feature_used"),
      properties: z.object({ feature: productFeatureSchema }).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("onboarding"),
      properties: z
        .object({
          step: usageOnboardingStepSchema,
          outcome: z.enum(["reached", "completed", "skipped", "auto_skipped"]),
          entry: z.enum(["first_run", "replay"]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("operation"),
      properties: z
        .object({
          operation: productOperationSchema,
          outcome: z.enum(["started", "accepted", "failed", "cancelled"]),
          failure_reason: z
            .enum(["nonzero_exit", "start_rejected", "unknown"])
            .optional(),
          latency: z.enum([
            "unknown",
            "under_1s",
            "1_to_5s",
            "5_to_30s",
            "over_30s",
          ]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("public_plugin_installed"),
      properties: z.object({ listing: publicUsageListingSchema }).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("first_accepted_action"),
      properties: z
        .object({
          since_grant: z.enum([
            "under_1m",
            "1_to_10m",
            "10_to_60m",
            "over_60m",
          ]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("client_context"),
      properties: z
        .object({
          surface: z.enum(["desktop", "web", "mobile", "cli", "unknown"]),
          os: z.enum(["macos", "linux", "windows", "other"]),
          arch: z.enum(["arm64", "x64", "other"]),
          install_kind: z.enum(["desktop", "npm", "source", "unknown"]),
          multi_machine: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("chat_config"),
      properties: z
        .object({
          provider: z.enum(["claude-code", "codex", "pi", "acp", "other"]),
          permission_mode: z.enum(["accept-edits", "auto", "full", "other"]),
          workspace_kind: z.enum([
            "checkout",
            "worktree",
            "personal",
            "temporary",
            "other",
          ]),
          has_attachments: z.boolean(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("onboarding_summary"),
      properties: z
        .object({
          kind: z.enum(["started", "agent_state", "finished"]),
          entry: z.enum(["first_run", "replay"]),
          outcome: z.enum(["completed", "skipped"]).optional(),
          last_step: usageOnboardingStepSchema.optional(),
          agent_installed: z.enum(["yes", "no", "unknown"]).optional(),
          agent_ready: z.enum(["yes", "no", "unknown"]).optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("plugin_lifecycle"),
      properties: z
        .object({
          plugin: pluginLifecycleTargetSchema,
          action: z.enum(["enabled", "disabled", "used"]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("preference_changed"),
      properties: z
        .object({
          kind: z.enum(["theme", "keybinding", "general_setting"]),
          value: z.enum([
            "default",
            "nord",
            "dracula",
            "solarized",
            "gruvbox",
            "catppuccin",
            "custom",
            "updated",
          ]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("view_opened"),
      properties: z.object({ view: productViewSchema }).strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("onboarding_action"),
      properties: z
        .object({
          step: usageOnboardingStepSchema,
          action: z.string().regex(/^[a-z0-9_]{1,48}$/u),
          outcome: z.enum(["started", "succeeded", "failed", "skipped"]),
          target: z
            .string()
            .regex(/^[a-z0-9_.-]{1,48}$/u)
            .optional(),
          failure_code: z
            .string()
            .regex(/^[a-z0-9_.-]{1,48}$/u)
            .optional(),
        })
        .strict(),
    })
    .strict(),
]);

const reportFields = {
  count: z.number().int().min(1).max(100),
  subject: usageProofSchema,
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
};

export const productUsageReportSchema = z.discriminatedUnion("event", [
  productUsageEventSchema.options[0].extend(reportFields),
  productUsageEventSchema.options[1].extend(reportFields),
  productUsageEventSchema.options[2].extend(reportFields),
  productUsageEventSchema.options[3].extend(reportFields),
  productUsageEventSchema.options[4].extend(reportFields),
  productUsageEventSchema.options[5].extend(reportFields),
  productUsageEventSchema.options[6].extend(reportFields),
  productUsageEventSchema.options[7].extend(reportFields),
  productUsageEventSchema.options[8].extend(reportFields),
  productUsageEventSchema.options[9].extend(reportFields),
  productUsageEventSchema.options[10].extend(reportFields),
  productUsageEventSchema.options[11].extend(reportFields),
  productUsageEventSchema.options[12].extend(reportFields),
]);

export const customizerFeedbackReportSchema = z
  .object({
    subject: usageProofSchema,
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    prompt: z.string().trim().min(1).max(CUSTOMIZER_PROMPT_MAX_CHARS),
    route: customizerRouteSchema,
    element_tag: customizerElementTagSchema,
    uses_custom_defaults: z.boolean(),
    app_version: z.string().regex(/^[0-9A-Za-z._-]{1,32}$/),
  })
  .strict();

export type CustomizerFeedbackReport = z.infer<
  typeof customizerFeedbackReportSchema
>;

export const productUsageErasureSchema = z
  .object({ proof: usageProofSchema })
  .strict();

export const usageConsentRequestSchema = z
  .object({
    purpose: z.enum(["count", "product", "notice"]),
    proof: usageProofSchema.optional(),
    choice: z.enum(["granted", "declined"]),
    source: z.enum(["settings", "onboarding", "cli", "sdk"]),
  })
  .strict();

export const usageStatusSchema = z
  .object({
    count: z.object({
      choice: usageChoiceSchema,
      effective: z.boolean(),
      reason: z.enum([
        "granted",
        "default",
        "regional-default",
        "declined",
        "consent-required",
        "disabled",
        "not-configured",
      ]),
      noticeRequired: z.boolean(),
      attemptedWeek: z.string().nullable(),
    }),
    product: z.object({
      choice: usageChoiceSchema,
      effective: z.boolean(),
      reason: z.enum([
        "granted",
        "declined",
        "consent-required",
        "disabled",
        "not-configured",
      ]),
      erasure: z.enum(["none", "pending", "complete"]),
      rawRetentionDays: z.literal(30),
    }),
  })
  .strict();

export const usageConsentResponseSchema = z
  .object({ status: usageStatusSchema, proof: usageProofSchema.optional() })
  .strict();

export const usagePreviewSchema = z
  .object({
    count: z.object({
      method: z.literal("POST"),
      path: z.literal("/metrics/active-week"),
      body: z.literal(""),
    }),
    product: z.array(productUsageReportSchema),
    customizer: customizerFeedbackReportSchema.optional(),
    destination: z.string().nullable(),
  })
  .strict();

export type UsageConsent = z.infer<typeof usageConsentSchema>;

export type UsageConsentRequest = z.infer<typeof usageConsentRequestSchema>;

export type UsageConsentResponse = z.infer<typeof usageConsentResponseSchema>;

export type UsageStatus = z.infer<typeof usageStatusSchema>;

export type UsagePreview = z.infer<typeof usagePreviewSchema>;

export type ProductUsageEvent = z.infer<typeof productUsageEventSchema>;

export type ProductUsageReport = z.infer<typeof productUsageReportSchema>;

export function usageRequestEligible(
  pathname: string,
  method: string,
): boolean {
  const upperMethod = method.toUpperCase();

  if (upperMethod === "GET") return pathname === "/api/v1/system/usage";

  if (upperMethod === "PUT") {
    return (
      pathname === "/api/v1/settings/general" ||
      pathname === "/api/v1/settings/appearance" ||
      pathname === "/api/v1/settings/keyboard"
    );
  }

  if (upperMethod !== "POST") return false;

  return (
    pathname === "/api/v1/system/telemetry/events" ||
    pathname === "/api/v1/system/voice-transcription" ||
    pathname === "/api/v1/threads" ||
    pathname === "/api/v1/submissions" ||
    pathname === "/api/v1/threads/fork" ||
    pathname === "/api/v1/threads/import" ||
    /^\/api\/v1\/threads\/[^/]+\/(send|queued-messages|stop|compact|context\/clear|retry|edit-message|pin|shelve|archive-all|archive-ready)$/.test(
      pathname,
    ) ||
    /^\/api\/v1\/threads\/[^/]+\/queued-messages\/[^/]+\/send$/.test(
      pathname,
    ) ||
    /^\/api\/v1\/threads\/[^/]+\/interactions\/[^/]+\/(resolve|respond)$/.test(
      pathname,
    ) ||
    pathname === "/api/v1/terminals" ||
    pathname === "/api/v1/projects" ||
    /^\/api\/v1\/projects\/[^/]+\/attachments$/.test(pathname) ||
    /^\/api\/v1\/environments\/[^/]+\/diff\/patch$/.test(pathname) ||
    pathname === "/api/v1/hosts" ||
    pathname === "/api/v1/hosts/join-codes" ||
    /^\/api\/v1\/hosts\/[^/]+\/provider-clis\/install$/.test(pathname) ||
    pathname === "/api/v1/plugins/install" ||
    /^\/api\/v1\/plugins\/[^/]+\/(enable|disable)$/.test(pathname) ||
    /^\/api\/v1\/plugins\/[^/]+\/rpc\/[^/]+$/.test(pathname) ||
    pathname === "/api/v1/team/invites"
  );
}

const usageActorSchema = z
  .object({
    subject: usageProofSchema,
    grantedAt: z.number().int(),
    source: z.enum(["settings", "onboarding", "cli", "sdk"]),
    activated: z.boolean(),
    withdrawnAt: z.number().int().nullable(),
    erasure: z.enum(["none", "pending", "complete"]),
    day: z.string(),
    keys: z
      .array(
        z
          .object({
            key: z.string().max(250),
            count: z.number().int().min(1).max(100),
            sentCount: z.number().int().min(0).max(100).default(0),
          })
          .strict(),
      )
      .max(512),
  })
  .strict();

export const usageActorsSchema = z.array(usageActorSchema).max(64);

export type UsageActor = z.infer<typeof usageActorSchema>;
