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

export const macosPermissionsStatusSchema = z
  .object({
    platform: hostPlatformSchema,
    checkedAt: z.iso.datetime(),
    overall: macosPermissionsOverallStatusSchema,
    fullDiskAccess: z
      .object({
        status: macosFullDiskAccessStatusSchema,
      })
      .strict(),
    launchAgentAttribution: z
      .object({
        status: macosLaunchAgentAttributionStatusSchema,
        plistPath: z.string().min(1).nullable(),
        label: z.string().min(1).nullable(),
        currentProgram: z.string().min(1).nullable(),
        appBundlePath: z.string().min(1).nullable(),
        appBundleInstalled: z.boolean(),
        plistUpdatedPendingRestart: z.boolean(),
        migrationCommand: z.string().min(1).nullable(),
      })
      .strict(),
  })
  .strict();

export type MacosPermissionsStatus = z.infer<
  typeof macosPermissionsStatusSchema
>;
