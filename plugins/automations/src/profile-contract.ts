import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { roleSchema } from "./bot-profile-contract.js";
import {
  localProfileSource,
  profileManifest,
  profileName,
  profileHandle,
} from "./profile-package.js";
import {
  workflowId,
  workflowHash,
  workflowRpcContract,
} from "./workflow-contract.js";

export const profileFields = [
  "name",
  "handle",
  "role",
  "skills",
  "capabilities",
  "schedules",
  "workflow",
] as const;

const field = z.enum(profileFields);

export type ProfileField = z.infer<typeof field>;

const assignment = z.strictObject({
  projectId: workflowId,
  projectName: z.string(),
  assignmentId: workflowId,
  generation: z.int().nonnegative(),
  revision: z.int().nonnegative(),
});

const identity = z.strictObject({
  profileId: workflowId,
  revision: z.int().positive(),
  name: roleSchema.shape.name,
  handle: roleSchema.shape.handle,
  assignments: z.array(assignment),
});

export type ProfileIdentity = z.infer<typeof identity>;

const project = z.strictObject({ projectId: workflowId });

const selection = z.strictObject({
  profileId: workflowId,
  assignmentId: workflowId,
  generation: z.int().nonnegative(),
});

const proposal = project.extend({
  requestId: workflowId,
  source: z.union([
    localProfileSource,
    z.strictObject({ kind: z.literal("rollback"), receiptId: workflowId }),
  ]),
  target: z.union([
    z.strictObject({
      kind: z.enum(["new", "copy"]),
      name: profileName,
      handle: profileHandle,
    }),
    selection.extend({ kind: z.literal("update") }),
  ]),
  choices: z.partialRecord(field, z.enum(["local", "incoming"])),
});

export type ProfileProposal = z.infer<typeof proposal>;

const receipt = z.strictObject({
  kind: z.literal("profile"),
  receiptId: workflowId,
  profileId: workflowId,
  assignmentId: workflowId,
  generation: z.int().nonnegative(),
  revision: z.int().positive(),
  projectId: workflowId,
  handle: profileHandle,
  packageDigest: workflowHash,
  disabled: z.literal(true),
});

export type ProfileReceipt = z.infer<typeof receipt>;

const change = z.strictObject({
  field,
  base: z.string().nullable(),
  local: z.string().nullable(),
  incoming: z.string().nullable(),
  conflict: z.boolean(),
  selected: z.enum(["local", "incoming"]).nullable(),
});

const preview = z.strictObject({
  reviewId: workflowId,
  digest: workflowHash,
  packageDigest: workflowHash,
  projectName: z.string(),
  source: z.enum(["markdown", "orca", "package", "rollback"]),
  manifest: profileManifest,
  proposed: profileManifest,
  current: identity.nullable(),
  collision: identity.extend({ role: z.string() }).nullable(),
  changes: z.array(change),
  unavailable: z.array(z.string()),
  missingSkills: z.array(z.string()),
  workflowCapabilities: z.array(z.string()),
  previous: receipt.nullable(),
});

export type ProfilePreview = z.infer<typeof preview>;

const options = z.array(
  identity.extend({
    history: z.array(
      z.strictObject({ receiptId: workflowId, revision: z.int().positive() }),
    ),
  }),
);

export type ProfileOption = z.infer<typeof options>[number];

export const profileInstall = proposal.extend({
  kind: z.literal("profile"),
  reviewId: workflowId,
  digest: workflowHash,
});

export type ProfileInstall = z.infer<typeof profileInstall>;

export const profileRpcContract = defineRpcContract({
  workflow_profile_inspect: {
    input: localProfileSource,
    output: profileManifest,
  },
  workflow_profile_status: {
    input: project.extend({ requestId: workflowId, digest: workflowHash }),
    output: receipt.nullable(),
  },
  workflow_profile_options: { input: project, output: options },
  workflow_profile_review: { input: proposal, output: preview },
  workflow_profile_export: {
    input: project.extend(selection.shape),
    output: z.strictObject({
      text: z.string(),
      packageDigest: workflowHash,
    }),
  },
  workflow_install: {
    input: z.union([
      workflowRpcContract.workflow_install.input,
      profileInstall,
    ]),
    output: z.union([workflowRpcContract.workflow_install.output, receipt]),
  },
});
