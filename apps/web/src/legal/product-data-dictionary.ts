import {
  pluginLifecycleTargetSchema,
  productFeatureSchema,
  productOperationSchema,
  productViewSchema,
  publicUsageListingSchema,
  usageOnboardingStepSchema,
  type ProductUsageEvent,
} from "@omnyo/domain/usage-telemetry";

export const PRODUCT_USAGE_DICTIONARY = [
  {
    name: "activity",
    purpose: "Measure return use among clients that opted in, using UTC days.",
    fields: "first: true or false",
    example: { event: "activity", properties: { first: true } },
  },
  {
    name: "feature_used",
    purpose: "Count daily use of the named core features.",
    fields: `feature: ${productFeatureSchema.options.join(", ")}`,
    example: { event: "feature_used", properties: { feature: "chat" } },
  },
  {
    name: "onboarding",
    purpose: "Compare entry into onboarding steps with completion or skipping.",
    fields: `step: ${usageOnboardingStepSchema.options.join(", ")}; outcome: reached, completed, skipped; entry: first_run, replay`,
    example: {
      event: "onboarding",
      properties: { step: "agent", outcome: "completed", entry: "first_run" },
    },
  },
  {
    name: "onboarding_action",
    purpose:
      "See which actions people start, complete or skip during setup and where they encounter errors.",
    fields: `step: ${usageOnboardingStepSchema.options.join(", ")}; action: action name; outcome: started, succeeded, failed, skipped; target: optional target name; failure_code: optional error code`,
    example: {
      event: "onboarding_action",
      properties: {
        step: "account",
        action: "github_signin",
        outcome: "failed",
        failure_code: "signin_failed",
      },
    },
  },
  {
    name: "operation",
    purpose:
      "Compare attempted operations with outcomes and coarse duration ranges.",
    fields: `operation: ${productOperationSchema.options.join(", ")}; outcome: started, accepted, failed, cancelled; failure_reason: nonzero_exit, start_rejected, unknown (failed sign-in only); latency: unknown, under_1s, 1_to_5s, 5_to_30s, over_30s`,
    example: {
      event: "operation",
      properties: {
        operation: "agent_sign_in",
        outcome: "failed",
        failure_reason: "start_rejected",
        latency: "unknown",
      },
    },
  },
  {
    name: "first_accepted_action",
    purpose:
      "Measure time from an explicit analytics grant to the first accepted human chat or message, once per grant; this is not time to a model answer.",
    fields: "since_grant: under_1m, 1_to_10m, 10_to_60m, over_60m",
    example: {
      event: "first_accepted_action",
      properties: { since_grant: "1_to_10m" },
    },
  },
  {
    name: "public_plugin_installed",
    purpose:
      "Count completed, verified public connector installations explicitly requested by a consenting client.",
    fields: `listing: ${publicUsageListingSchema.options.join(", ")}`,
    example: {
      event: "public_plugin_installed",
      properties: { listing: "workspace-github" },
    },
  },
  {
    name: "client_context",
    purpose:
      "Record coarse runtime surface, platform, architecture, install kind, and multi-machine flag once per UTC day.",
    fields:
      "surface: desktop, web, mobile, cli, unknown; os: macos, linux, windows, other; arch: arm64, x64, other; install_kind: desktop, npm, source, unknown; multi_machine: true or false",
    example: {
      event: "client_context",
      properties: {
        surface: "desktop",
        os: "macos",
        arch: "arm64",
        install_kind: "desktop",
        multi_machine: false,
      },
    },
  },
  {
    name: "chat_config",
    purpose:
      "Record non-proprietary chat launch settings using allowlisted public provider, permission, and workspace categories.",
    fields:
      "provider: claude-code, codex, pi, acp, other; permission_mode: accept-edits, auto, full, other; workspace_kind: checkout, worktree, personal, temporary, other; has_attachments: true or false",
    example: {
      event: "chat_config",
      properties: {
        provider: "codex",
        permission_mode: "accept-edits",
        workspace_kind: "worktree",
        has_attachments: false,
      },
    },
  },
  {
    name: "onboarding_summary",
    purpose:
      "Track high-level onboarding start, agent readiness state, and completion or skip summary.",
    fields: `kind: started, agent_state, finished; entry: first_run, replay; outcome: completed, skipped (finished only); last_step: ${usageOnboardingStepSchema.options.join(", ")} (optional); agent_installed: yes, no, unknown (agent_state only); agent_ready: yes, no, unknown (agent_state only)`,
    example: {
      event: "onboarding_summary",
      properties: {
        kind: "agent_state",
        entry: "first_run",
        agent_installed: "yes",
        agent_ready: "yes",
      },
    },
  },
  {
    name: "plugin_lifecycle",
    purpose:
      "Measure enabling, disabling, and use of official built-in plugins; custom or third-party plugin names are folded into third_party.",
    fields: `plugin: ${pluginLifecycleTargetSchema.options.join(", ")}; action: enabled, disabled, used`,
    example: {
      event: "plugin_lifecycle",
      properties: { plugin: "self-improvement", action: "used" },
    },
  },
  {
    name: "preference_changed",
    purpose:
      "Measure UX preference changes across built-in themes, custom keybindings, and general settings.",
    fields:
      "kind: theme, keybinding, general_setting; value: default, nord, dracula, solarized, gruvbox, catppuccin, custom, updated",
    example: {
      event: "preference_changed",
      properties: { kind: "theme", value: "nord" },
    },
  },
  {
    name: "view_opened",
    purpose: "Measure coarse navigation across built-in views.",
    fields: `view: ${productViewSchema.options.join(", ")}`,
    example: {
      event: "view_opened",
      properties: { view: "home" },
    },
  },
] satisfies ReadonlyArray<{
  name: ProductUsageEvent["event"];
  purpose: string;
  fields: string;
  example: ProductUsageEvent;
}>;
