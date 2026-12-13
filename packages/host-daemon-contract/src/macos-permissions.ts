import { z } from "zod";
import { hostPlatformSchema } from "./local.js";

export const macosFullDiskAccessStatusSchema = z.enum([
  "granted",
  "denied",
  "unknown",
  "notApplicable",
]);

export type MacosFullDiskAccessStatus = z.infer<
  typeof macosFullDiskAccessStatusSchema
>;

export const macosScreenRecordingStatusSchema = z.enum([
  "granted",
  "denied",
  "unknown",
  "notApplicable",
]);

export type MacosScreenRecordingStatus = z.infer<
  typeof macosScreenRecordingStatusSchema
>;

export const macosLaunchAgentAttributionStatusSchema = z.enum([
  "appBundle",
  "standaloneNode",
  "directProcess",
  "notApplicable",
]);

export type MacosLaunchAgentAttributionStatus = z.infer<
  typeof macosLaunchAgentAttributionStatusSchema
>;

export const macosPermissionsOverallStatusSchema = z.enum([
  "ready",
  "needsAttention",
  "unknown",
  "notApplicable",
]);

export type MacosPermissionsOverallStatus = z.infer<
  typeof macosPermissionsOverallStatusSchema
>;

export const macosPermissionKindSchema = z.enum([
  "fullDiskAccess",
  "filesAndFolders",
  "accessibility",
  "screenRecording",
  "microphone",
  "automation",
]);

export type MacosPermissionKind = z.infer<typeof macosPermissionKindSchema>;

export const macosPermissionCaughtSourceSchema = z.enum([
  "command",
  "tool",
  "host_rpc",
  "error",
]);

export type MacosPermissionCaughtSource = z.infer<
  typeof macosPermissionCaughtSourceSchema
>;

export const macosPermissionCaughtIssueSchema = z
  .object({
    permission: macosPermissionKindSchema,
    source: macosPermissionCaughtSourceSchema,
    summary: z.string().min(1),
    detail: z.string().min(1),
    targetPath: z.string().min(1).nullable(),
    threadId: z.string().min(1).nullable(),
    detectedAt: z.iso.datetime(),
    occurrenceCount: z.number().int().positive(),
  })
  .strict();

export type MacosPermissionCaughtIssue = z.infer<
  typeof macosPermissionCaughtIssueSchema
>;

export const macosLaunchAgentRepairResultSchema = z
  .object({
    status: z.enum(["restarting", "plist_updated", "already_configured"]),
    plistPath: z.string().min(1),
    label: z.string().min(1),
    appBundlePath: z.string().min(1),
    supervisorPath: z.string().min(1),
    backupPath: z.string().min(1).nullable(),
  })
  .strict();

export type MacosLaunchAgentRepairResult = z.infer<
  typeof macosLaunchAgentRepairResultSchema
>;

export const macosOpenPrivacySettingsResultSchema = z
  .object({
    opened: z.boolean(),
  })
  .strict();

export type MacosOpenPrivacySettingsResult = z.infer<
  typeof macosOpenPrivacySettingsResultSchema
>;

export const macosWorkerSetupPhaseSchema = z.enum([
  "available",
  "confirm",
  "installing",
  "waitingForIdle",
  "switching",
  "permissions",
  "spotlight",
  "complete",
  "unverified",
  "limited",
  "repairNeeded",
]);

export type MacosWorkerSetupPhase = z.infer<typeof macosWorkerSetupPhaseSchema>;

export const macosPermissionsStatusSchema = z
  .object({
    platform: hostPlatformSchema,
    checkedAt: z.iso.datetime(),
    overall: macosPermissionsOverallStatusSchema,
    workerSetup: macosWorkerSetupPhaseSchema.optional(),
    fullDiskAccess: z
      .object({
        status: macosFullDiskAccessStatusSchema,
      })
      .strict(),
    screenRecording: z
      .object({
        status: macosScreenRecordingStatusSchema,
      })
      .strict()
      .optional(),
    launchAgentAttribution: z
      .object({
        status: macosLaunchAgentAttributionStatusSchema,
        plistPath: z.string().min(1).nullable(),
        label: z.string().min(1).nullable(),
        currentProgram: z.string().min(1).nullable(),
        appBundlePath: z.string().min(1).nullable(),
        appBundleInstalled: z.boolean(),
        plistUpdatedPendingRestart: z.boolean(),
        canRepairInApp: z.boolean(),
      })
      .strict(),
  })
  .strict();

export type MacosPermissionsStatus = z.infer<
  typeof macosPermissionsStatusSchema
>;
