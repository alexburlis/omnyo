import type { PluginRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { recipeCatalog } from "./bot-recipes.js";
import { proposedReads } from "./bot-operations.js";
import { botListItemSchema, botSourceKindSchema } from "./rpc-types.js";

const id = z.string().min(1).max(256);

const revision = z.int().positive();

export const handleSchema = z
  .string()
  .regex(/^[a-z0-9_-]{1,40}$/u)
  .refine(
    (value) => value !== "luna",
    "Luna is reserved for the workspace coordinator.",
  );

export const roleSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  handle: handleSchema,
  role: z.string().trim().min(1).max(4000),
  playbook: z.string().max(8000),
  skills: z.array(id).max(32),
});

export const localSchema = z
  .strictObject({
    instructions: z.string().max(8000),
    pinned: z.boolean(),
    hostId: id.nullable(),
    providerId: id.nullable(),
    model: id.nullable(),
    reasoning: id.nullable(),
    ceiling: z.enum(["interactive", "schedule"]),
    backgroundLimit: z.union([z.literal(0), z.literal(2)]),
  })
  .refine(
    (value) => value.backgroundLimit === (value.ceiling === "schedule" ? 2 : 0),
  );

export const proposalSchema = z.strictObject({
  name: z.string().trim().max(100),
  role: z.string().trim().min(1).max(4000),
  sources: z.string().max(500),
  reads: proposedReads.optional(),
  trigger: z.string().max(500),
});

const ref = z.strictObject({
  assignmentId: id,
  projectId: id,
  generation: revision,
  revision,
});

const source = z.strictObject({ source: botSourceKindSchema, sourceId: id });

const target = { profileId: id, revision };

const binding = source.extend({ roleRevision: revision });

const assignment = ref.extend({
  state: z.enum(["active", "paused"]),
  pauseGroup: id.nullable(),
  pinned: z.boolean(),
  pinnedRole: roleSchema.nullable(),
  local: localSchema.nullable(),
  roleRevision: revision,
  bindings: z.array(binding),
});

const starterIdentity = z.strictObject({
  recipeId: revision,
  version: revision,
});

const starter = starterIdentity
  .refine(({ recipeId, version }) =>
    recipeCatalog.some(
      (r) => r.id === recipeId && r.version === version && !r.unavailable,
    ),
  )
  .optional();

const profile = roleSchema.extend({
  starter: starterIdentity.optional(),
  profileId: id,
  revision,
  roleRevision: revision,
  state: z.enum(["draft", "active", "paused"]),
  assignments: z.array(assignment),
});

const job = botListItemSchema.extend({
  projectId: id,
  sourceId: id,
  trigger: z.string(),
  last: z.string().nullable(),
  next: z.string().nullable(),
  result: z.string().nullable(),
  registration: z.string(),
});

const project = z.strictObject({ id, name: z.string(), hosts: z.array(id) });

const draft = z.strictObject({
  starter,
  draftId: id,
  projectId: id,
  role: roleSchema,
  local: localSchema,
  proposalId: id.nullable(),
});

export type Handoff = z.infer<typeof draft>;

const list = z.strictObject({
  version: z.literal(1),
  registration: id,
  ownerKey: id,
  admin: z.boolean(),
  learning: z
    .array(z.strictObject({ projectId: id, registration: id }))
    .optional(),
  profiles: z.array(profile),
  drafts: z.array(z.strictObject({ draftId: id, projectId: id, name: id })),
  projects: z.array(project),
  jobs: z.array(job),
  sources: z.array(
    z.strictObject({
      source: botSourceKindSchema,
      state: z.enum(["ok", "disabled", "absent", "error"]),
    }),
  ),
});

const command = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create"),
    automaticLearning: id.optional(),
    starter,
    role: roleSchema,
    projectId: id,
    local: localSchema,
    proposalId: id.nullable(),
    draftId: id.optional(),
  }),
  z.strictObject({ action: z.literal("update"), ...target, role: roleSchema }),
  z.strictObject({
    action: z.enum(["enable", "pause", "resume", "archive"]),
    ...target,
  }),
  z.strictObject({
    action: z.literal("assign"),
    ...target,
    projectId: id,
    local: localSchema,
  }),
  z.strictObject({
    action: z.literal("edit"),
    ...target,
    assignment: ref,
    local: localSchema,
  }),
  z.strictObject({
    action: z.enum(["remove", "pauseAssignment", "resumeAssignment"]),
    ...target,
    assignment: ref,
  }),
  z.strictObject({
    action: z.literal("bind"),
    ...target,
    assignment: ref,
    job: source.extend({ registration: z.string() }),
  }),
  z.strictObject({
    action: z.literal("unbind"),
    ...target,
    assignment: ref,
    job: source,
  }),
  z.strictObject({
    action: z.enum(["pauseProject", "resumeProject"]),
    projectId: id,
    group: id.nullable(),
    assignments: z.array(ref).min(1),
  }),
]);

const receipt = z.strictObject({
  ok: z.literal(true),
  profileId: id.nullable(),
  changed: z.array(ref),
  conflicts: z.array(id),
});

const conflict = z.strictObject({
  ok: z.literal(false),
  reason: z.enum([
    "duplicate",
    "stale",
    "bound",
    "unavailable",
    "changed",
    "held",
  ]),
  profileId: id.nullable(),
});

export const profileContract = {
  bot_profiles_list: {
    input: z.strictObject({ projectId: id.nullable() }),
    output: list,
  },
  bot_profile_share_draft: {
    input: z.strictObject({ registration: id, draft }),
    output: z.strictObject({ draftId: id }),
  },
  bot_profile_open_draft: {
    input: z.strictObject({ draftId: id }),
    output: draft,
  },
  bot_profile_defaults: {
    input: z.strictObject({ projectId: id }),
    output: z
      .object({
        providerId: id,
        model: id,
        reasoningLevel: z.string().nullable(),
      })
      .nullable(),
  },
  bot_profile_apply: {
    input: z.strictObject({ registration: id, requestId: id, command }),
    output: z.discriminatedUnion("ok", [receipt, conflict]),
  },
  bot_profile_receipt: {
    input: z.strictObject({ requestId: id }),
    output: receipt.nullable(),
  },
  bot_profile_proposal: {
    input: z.strictObject({ threadId: id }),
    output: proposalSchema.extend({ proposalId: id, projectId: id }).nullable(),
  },
} satisfies PluginRpcContract;

export type BotRole = z.infer<typeof roleSchema>;

export type BotLocal = z.infer<typeof localSchema>;

export type BotAssignment = z.infer<typeof assignment>;

export type AssignmentRef = z.infer<typeof ref>;

export type BotProfile = z.infer<typeof profile>;

export type ProfileList = z.infer<typeof list>;

export type ProfileJob = z.infer<typeof job>;

export type ProfileCommand = z.infer<typeof command>;

export type ProfileReceipt = z.infer<typeof receipt>;

export type ProfileResult = ProfileReceipt | z.infer<typeof conflict>;

export type BotProposal = z.infer<
  typeof profileContract.bot_profile_proposal.output
>;

export { assignmentRef, emptyLocal } from "./bot-profile-values.js";
