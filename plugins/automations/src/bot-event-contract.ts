import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  maxFieldLength,
  gateFamilies,
  maxGateLength,
  maxTestArgs,
  repositoryFile,
} from "./bot-event-fields.js";

const id = z
  .string()
  .min(1)
  .max(maxFieldLength)
  .refine((v) => v.trim() === v);

const time = z.int().nonnegative().max(8640000000000000);

const revision = z.int().positive();

export const digest = z.string().regex(/^[0-9a-f]{64}$/u);

const head = z.string().regex(/^[0-9a-f]{40}$/u);

const repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/u);

export const target = z.strictObject({
  projectId: id,
  assignmentId: id,
  generation: revision,
  triggerId: id,
});

export const level = z.enum(["notify", "investigate", "fix", "draft"]);

export type Level = z.infer<typeof level>;

const grant = z.strictObject({ id, revision });

const github = z.strictObject({
  kind: z.literal("github"),
  repositoryId: revision,
  repo,
  prNumber: revision,
  head,
  name: id,
});

const sentry = z.strictObject({
  kind: z.literal("sentry"),
  projectId: id,
  organization: id,
});

const filter = z.discriminatedUnion("kind", [
  github.extend({
    provider: z.enum(["check", "actions", "status"]).optional(),
    stream: digest.optional(),
    watch: z.strictObject({
      watchId: id,
      epoch: revision,
      node: id,
      profileId: id,
      accountId: id,
      organizationId: id,
      hostId: id,
      ruleRevision: revision.nullable(),
    }),
  }),
  sentry,
]);

const wait = z.strictObject({
  instanceId: id,
  versionId: id,
  threadId: id,
  entryId: id,
  subscriptionId: id,
  epoch: revision,
  eventType: id,
  deadline: time,
});

export const condition = z.discriminatedUnion("family", [
  z.strictObject({
    family: z.enum(["file", "host", "http"]),
    target: z.string().min(1).max(400),
    revision,
    grant,
  }),
  z.strictObject({
    family: z.literal("command"),
    target: id,
    revision,
    grant,
    scriptDigest: digest,
    hostId: id,
  }),
]);

export const options = z.strictObject({
  edit: z
    .strictObject({
      file: id.refine(repositoryFile),
      test: z.array(id).min(1).max(maxTestArgs),
    })
    .optional(),
  gate: z
    .strictObject({
      family: z.enum(gateFamilies),
      target: z.string().trim().min(1).max(maxGateLength),
    })
    .optional(),
  wait: wait.optional(),
});

export type Options = z.infer<typeof options>;

export const policy = target.extend({
  options: options.optional(),
  authority: digest.optional(),
  principal: id,
  workspaceId: id,
  assignmentRevision: revision,
  roleRevision: revision,
  audience: id,
  accountRevision: id,
  connection: id,
  sourceGrant: grant,
  actionId: id,
  actionRevision: revision,
  level,
  filter,
  expiresAt: time,
  maxAgeMs: revision,
  privateThreadId: id,
  condition: condition.nullable(),
  wait: wait.nullable(),
  allowance: z
    .strictObject({
      grant,
      account: digest.optional(),
      hostId: id,
      hostIdentity: id,
      provider: z.enum(["codex", "claude-code"]),
      model: id,
      projectDaily: revision,
      workspaceDaily: revision,
    })
    .nullable(),
  edit: z
    .strictObject({
      grant,
      repositoryId: revision,
      change: id,
      paths: z.array(id).min(1).max(32),
      tests: z.array(z.array(id).min(1).max(64)).min(1).max(16),
      maxFiles: revision,
    })
    .nullable(),
});

export type Policy = z.infer<typeof policy>;

export type Target = z.infer<typeof target>;

export type Condition = z.infer<typeof condition>;

export function hold(p: Policy): string | null {
  if (p.level === "draft")
    return "Drafts need a separate publication review. This rule cannot publish.";

  if (p.level === "notify") return null;

  if (p.filter.kind !== "github")
    return "This source supports private findings only.";

  if (!p.allowance) return "Review the model allowance and read access first.";

  if (
    p.level === "fix" &&
    (!p.edit || p.edit.repositoryId !== p.filter.repositoryId)
  )
    return "Grant local edits for this repository and review the test limits first.";

  return null;
}

const occurrence = {
  accountRevision: id,
  connection: id,
  revision: id,
  occurredAt: time,
};

export const evidence = z.discriminatedUnion("kind", [
  github.extend({
    ...occurrence,
    ready: z.boolean(),
    provider: z.enum(["actions", "check", "status"]),
    runId: z.int().nonnegative(),
    checkId: z.int().nonnegative(),
    attempt: z.int().nonnegative(),
    conclusion: id,
  }),
  sentry.extend({
    ...occurrence,
    issueId: z.string().regex(/^\d+$/u),
    status: id,
    substatus: z.string().max(80),
    level: id,
  }),
]);

export type Evidence = z.infer<typeof evidence>;

export const waitDecision = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("pending") }),
  z.strictObject({
    kind: z.literal("accepted"),
    receiptId: digest,
    digest,
    at: time,
  }),
  z.strictObject({ kind: z.literal("expired"), at: time }),
  z.strictObject({ kind: z.literal("closed"), at: time }),
]);

export type Decision = z.infer<typeof waitDecision>;

export const conditionState = z.enum([
  "met",
  "false",
  "failed",
  "unavailable",
  "expired",
]);

export type ConditionState = z.infer<typeof conditionState>;

const choice = z.strictObject({
  level,
  digest: digest.nullable(),
  reason: z.string().nullable(),
  policy: policy.nullable(),
});

const view = z.strictObject({
  target,
  revision: z.int().nonnegative(),
  effective: policy.nullable(),
  enabledAt: time.nullable(),
  lastReceipt: z
    .strictObject({ id: digest, detail: z.string(), event: evidence })
    .nullable(),
  choices: z.array(choice),
  lastRevision: id.nullable(),
  status: z.string(),
  decision: waitDecision.nullable(),
});

export type RuleView = z.infer<typeof view>;

export const waitChoices = z.array(wait.omit({ deadline: true }));

export type WaitChoice = z.infer<typeof waitChoices>[number];

export const sourceRpc = defineRpcContract({
  bot_event_waits: { input: target, output: waitChoices },
  bot_event_sources: {
    input: target.omit({ triggerId: true }),
    output: z.strictObject({
      sources: z.array(
        z.strictObject({
          target,
          name: id,
          repo: id,
          number: revision.nullable(),
        }),
      ),
      githubUnavailable: z.boolean(),
    }),
  },
});

export type EventSource = z.infer<
  typeof sourceRpc.bot_event_sources.output
>["sources"][number];

const conditionRequest = z.strictObject({
  receipt: digest,
  condition,
  expires: z.int().positive(),
});

export const conditionRpc = defineRpcContract({
  bot_condition_current: { input: conditionRequest, output: z.boolean() },
  bot_condition_run: { input: conditionRequest, output: conditionState },
});

export const eventRpc = defineRpcContract({
  bot_event_rule: {
    input: target.extend({
      options: options.optional(),
      command: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("view") }),
        z.strictObject({ kind: z.literal("pause"), revision }),
        z.strictObject({
          kind: z.literal("enable"),
          revision: z.int().nonnegative(),
          digest,
          level,
        }),
      ]),
    }),
    output: view,
  },
});

export type RuleInput = z.infer<typeof eventRpc.bot_event_rule.input>;
