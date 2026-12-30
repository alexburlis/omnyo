import { z } from "zod";
import { permissionModeSchema } from "./shared-types.js";

const hostStatusValues = ["connected", "disconnected"] as const;

export const hostStatusSchema = z.enum(hostStatusValues);

export const machineLifecycleSchema = z.object({
  phase: z.enum([
    "creating",
    "active",
    "suspending",
    "suspended",
    "resuming",
    "removing",
    "destroyed",
  ]),
  suspendedAt: z.number().nullable(),
  message: z.string().nullable(),
  pendingLog: z.string(),
  teardown: z
    .object({
      status: z.enum(["running", "failed", "removed"]),
      attempt: z.number().int().nonnegative(),
    })
    .nullable(),
});

export type MachineLifecycle = z.infer<typeof machineLifecycleSchema>;

export const hostTypeSchema = z.enum(["persistent", "ephemeral"]);

export type HostType = z.infer<typeof hostTypeSchema>;

export const hostAvailabilitySchema = z.enum(["available", "away"]);

export type HostAvailability = z.infer<typeof hostAvailabilitySchema>;

export const hostSharingAudienceSchema = z.enum([
  "personal",
  "restricted",
  "workspace",
]);

export type HostSharingAudience = z.infer<typeof hostSharingAudienceSchema>;

export const hostSharingSchema = z.object({
  sandboxed: z.boolean(),
  audience: hostSharingAudienceSchema,
  allowedUserIds: z.array(z.string().min(1)),
});

export type HostSharing = z.infer<typeof hostSharingSchema>;

export const hostPlatformSchema = z.enum([
  "darwin",
  "linux",
  "wsl",
  "win32",
  "unknown",
]);

export type HostPlatform = z.infer<typeof hostPlatformSchema>;

export const hostSchema = z.object({
  platform: hostPlatformSchema.optional(),
  managedFiles: z.literal(true).optional(),
  id: z.string(),
  name: z.string(),
  type: hostTypeSchema,
  status: hostStatusSchema,
  machineProviderId: z.string().nullable(),
  lifecycle: machineLifecycleSchema,
  maxPermissionMode: permissionModeSchema,
  availability: hostAvailabilitySchema,
  executionEnabled: z.boolean().optional(),
  lastSeenAt: z.number().nullable(),
  lastRejectedProtocolVersion: z.number().int().positive().nullable(),
  runtimeVersion: z.string().min(1).nullable().optional(),
  sharing: hostSharingSchema.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type Host = z.infer<typeof hostSchema>;
