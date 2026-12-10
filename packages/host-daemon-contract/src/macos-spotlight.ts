import { z } from "zod";
import { hostPlatformSchema } from "./local.js";

export const macosSpotlightFolderCategorySchema = z.enum([
  "code",
  "worktrees",
  "omnyo",
  "agents",
  "caches",
  "toolchains",
]);

export type MacosSpotlightFolderCategory = z.infer<
  typeof macosSpotlightFolderCategorySchema
>;

export const macosSpotlightIndexingStateSchema = z.enum([
  "enabled",
  "disabled",
  "unknown",
]);

export type MacosSpotlightIndexingState = z.infer<
  typeof macosSpotlightIndexingStateSchema
>;

export const macosSpotlightCandidateFolderSchema = z
  .object({
    path: z.string().min(1),
    label: z.string().min(1),
    category: macosSpotlightFolderCategorySchema,
    reason: z.string().min(1),
    excluded: z.boolean(),
  })
  .strict();

export type MacosSpotlightCandidateFolder = z.infer<
  typeof macosSpotlightCandidateFolderSchema
>;

export const macosSpotlightBackupInfoSchema = z
  .object({
    backupPath: z.string().min(1),
    createdAt: z.iso.datetime(),
    excludedCount: z.number().int().nonnegative(),
  })
  .strict();

export type MacosSpotlightBackupInfo = z.infer<
  typeof macosSpotlightBackupInfoSchema
>;

export const macosSpotlightStatusSchema = z
  .object({
    platform: hostPlatformSchema,
    checkedAt: z.iso.datetime(),
    indexingState: macosSpotlightIndexingStateSchema,
    exclusionsReadable: z.boolean(),
    existingExclusions: z.array(z.string().min(1)),
    recommendedFolders: z.array(macosSpotlightCandidateFolderSchema),
    pendingCount: z.number().int().nonnegative(),
    latestBackup: macosSpotlightBackupInfoSchema.nullable(),
    canApplyInApp: z.boolean(),
  })
  .strict();

export type MacosSpotlightStatus = z.infer<typeof macosSpotlightStatusSchema>;

export const macosSpotlightApplyResultSchema = z
  .object({
    status: z.enum([
      "applied",
      "already_configured",
      "requires_system_settings",
      "cancelled",
    ]),
    indexingEnabled: z.boolean(),
    addedPaths: z.array(z.string().min(1)),
    alreadyExcludedPaths: z.array(z.string().min(1)),
    totalExclusions: z.number().int().nonnegative(),
    backupPath: z.string().min(1).nullable(),
    restartedMds: z.boolean(),
  })
  .strict();

export type MacosSpotlightApplyResult = z.infer<
  typeof macosSpotlightApplyResultSchema
>;

export const macosSpotlightRestoreResultSchema = z
  .object({
    status: z.enum(["restored", "cancelled"]),
    restoredFromBackupPath: z.string().min(1),
    restartedMds: z.boolean(),
  })
  .strict();

export type MacosSpotlightRestoreResult = z.infer<
  typeof macosSpotlightRestoreResultSchema
>;

export const macosOpenSpotlightSettingsResultSchema = z
  .object({
    opened: z.boolean(),
  })
  .strict();

export type MacosOpenSpotlightSettingsResult = z.infer<
  typeof macosOpenSpotlightSettingsResultSchema
>;
