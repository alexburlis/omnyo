import { z } from "zod";
import {
  canonical,
  inspectWorkflowPackage,
  workflowDigest,
  WORKFLOW_PACKAGE_MAX_BYTES,
  workflowPackageSchema,
} from "./workflow-package.js";

import {
  checkProfileData,
  isProfileName,
  handlePattern,
  profileRoleLimit,
} from "./profile-source.js";

const utf8 = new TextEncoder();

const hash = z.string().regex(/^[a-f0-9]{64}$/);

const id = z
  .string()
  .regex(/^[a-z][a-z0-9_-]*(?:[.:-][a-z0-9_-]+)*$/)
  .max(128);

const distinct = (ids: string[]) => new Set(ids).size === ids.length;

export const profileHandle = z
  .string()
  .regex(handlePattern)
  .refine(isProfileName);

export const profileName = z.string().trim().min(1).refine(isProfileName);

const registryId = z
  .string()
  .max(256)
  .regex(
    /^(?:[a-z0-9][a-z0-9_.-]*\/){1,3}(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u,
  );

export const pinnedSkill = z.strictObject({
  id: z.union([id, registryId]),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/)
    .max(80),
  sha256: hash,
  required: z.boolean(),
});

const schedule = z.strictObject({
  id,
  hostTarget: z.enum(["local", "any"]).optional(),
  trigger: workflowPackageSchema.shape.trigger.refine(
    (trigger) => trigger.kind !== "manual",
  ),
});

export const profileManifest = z.strictObject({
  kind: z.literal("omnyo-profile"),
  schemaVersion: z.literal(1),
  packageId: id,
  revision: z.int().positive(),
  profile: z.strictObject({
    name: profileName.optional(),
    handle: profileHandle.optional(),
    role: z
      .string()
      .max(profileRoleLimit)
      .refine((value) => value.trim().length > 0),
    capabilities: z.array(id).max(64).refine(distinct),
    skills: z
      .array(pinnedSkill)
      .max(32)
      .refine((items) => distinct(items.map((item) => item.id))),
    schedules: z
      .array(schedule)
      .max(32)
      .refine((items) => distinct(items.map((item) => item.id))),
  }),
  workflow: workflowPackageSchema.optional(),
});

export type ProfileManifest = z.infer<typeof profileManifest>;

export const localProfileSource = z.strictObject({
  kind: z.enum(["markdown", "orca", "package"]),
  text: z.string().min(1).max(WORKFLOW_PACKAGE_MAX_BYTES),
});

export type LocalProfileSource = z.infer<typeof localProfileSource>;

export async function inspectProfileSource({ kind, text }: LocalProfileSource) {
  const bytes = utf8.encode(text);

  if (!bytes.length || bytes.length > WORKFLOW_PACKAGE_MAX_BYTES)
    throw new Error("Choose a nonempty profile up to 256 KiB.");

  try {
    if (/[\ud800-\udfff]/u.test(text)) throw new Error("Invalid encoding");
    const sourceDigest = await workflowDigest(bytes);
    const decoded = checkProfileData({ kind, text });

    const manifest = profileManifest.parse(
      kind === "package"
        ? decoded
        : {
            kind: "omnyo-profile",
            schemaVersion: 1,
            packageId: "local-" + sourceDigest,
            revision: 1,
            profile: {
              role: text,
              capabilities: [],
              skills: [],
              schedules: [],
            },
          },
    );

    const { profile, workflow } = manifest;

    if (
      workflow &&
      (workflow.skills.length ||
        workflow.flow.kind === "script-requirement" ||
        workflow.inputs.some((input) => input.default !== undefined) ||
        workflow.senderLabel !== undefined)
    )
      throw new Error("Unsupported embedded assets");
    const normalized = canonical(manifest);

    if (utf8.encode(normalized).length > WORKFLOW_PACKAGE_MAX_BYTES)
      throw new Error("Oversized profile");

    const digest = (value: unknown) =>
      workflowDigest(utf8.encode(canonical(value)));

    const [packageDigest, role, skills, schedules, capabilities, checked] =
      await Promise.all([
        digest(manifest),
        digest(profile.role),
        digest(profile.skills),
        digest(profile.schedules),
        digest(profile.capabilities),
        workflow && inspectWorkflowPackage(utf8.encode(canonical(workflow))),
      ]);

    return {
      manifest,
      text: normalized,
      packageDigest,
      sourceDigest,
      components: {
        role,
        skills,
        schedules,
        capabilities,
        workflow: checked?.packageDigest ?? null,
      },
      workflowCapabilities: checked?.capabilities ?? [],
    };
  } catch {
    throw new Error(
      "Unsupported or sensitive profile. Remove private data, commands and unsupported fields before reviewing it.",
    );
  }
}
