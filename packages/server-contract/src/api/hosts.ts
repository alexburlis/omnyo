import { z } from "zod";
import {
  hostAvailabilitySchema,
  hostSharingAudienceSchema,
  hostTypeSchema,
  jsonValueSchema,
  permissionModeSchema,
} from "@omnyo/domain";
import type { Host } from "@omnyo/domain";
import {
  macosPermissionKindSchema,
  type HostDaemonOnlineRpcResult,
  type MacosPermissionCaughtIssue,
  type MacosPermissionCaughtSource,
  type MacosPermissionKind,
  type MacosSpotlightBackupInfo,
  type MacosSpotlightCandidateFolder,
  type MacosSpotlightFolderCategory,
  type MacosSpotlightIndexingState,
} from "@omnyo/host-daemon-contract";
import {
  pathsExistRequestSchema,
  providerCliInstallEventSchema,
  providerCliInstallRequestSchema,
  type PathsExistRequest,
  type PathsExistResponse,
  type PickFolderResponse,
  type ProviderCliInstallEvent,
  type ProviderCliInstallRequest,
  type ProviderCliStatusResponse,
} from "@omnyo/host-daemon-contract/local";

export const hostDirectoryQuerySchema = z.object({
  path: z.string().min(1).optional(),
});

export type HostDirectoryQuery = z.infer<typeof hostDirectoryQuerySchema>;

export const hostDirectoryEntrySchema = z.object({
  kind: z.enum(["file", "directory"]),
  name: z.string(),
  path: z.string(),
});

export const hostDirectoryListingSchema = z.object({
  directory: z.string(),
  parent: z.string().nullable(),
  entries: z.array(hostDirectoryEntrySchema),
});

export type HostDirectoryListing = z.infer<typeof hostDirectoryListingSchema>;

export const hostDiscoveredRepoSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  lastActivityAt: z.string().datetime(),
  originUrl: z.string().min(1).nullable(),
  projectId: z.string().min(1).nullable(),
});

export type HostDiscoveredRepo = z.infer<typeof hostDiscoveredRepoSchema>;

export const hostDiscoveredReposResponseSchema = z.object({
  repos: z.array(hostDiscoveredRepoSchema),
  truncated: z.boolean(),
});

export type HostDiscoveredReposResponse = z.infer<
  typeof hostDiscoveredReposResponseSchema
>;

export const hostCloneDefaultPathQuerySchema = z.object({
  projectId: z.string().min(1),
});

export type HostCloneDefaultPathQuery = z.infer<
  typeof hostCloneDefaultPathQuerySchema
>;

export const hostCloneDefaultPathResponseSchema = z
  .object({ path: z.string().min(1) })
  .strict();

export type HostCloneDefaultPathResponse = z.infer<
  typeof hostCloneDefaultPathResponseSchema
>;

export const createHostJoinCodeRequestSchema = z.object({}).strict();

export type CreateHostJoinCodeRequest = z.infer<
  typeof createHostJoinCodeRequestSchema
>;

export const createMachineRequestSchema = z
  .object({
    machineProviderId: z.string().min(1),
    inputs: jsonValueSchema.nullable(),
    key: z.string().min(1).optional(),
  })
  .strict();

export type CreateMachineRequest = z.infer<typeof createMachineRequestSchema>;

export const hostEnrollmentCommandResponseSchema = z
  .object({
    command: z.string().min(1),
    windowsCommand: z.string().min(1),
    windowsSignInCommand: z.string().min(1).optional(),
    expiresAt: z.number().int().positive(),
    shortCommand: z
      .object({
        code: z.string().min(1),
        command: z.string().min(1),
        windowsCommand: z.string().min(1),
        windowsSignInCommand: z.string().min(1).optional(),
        pageUrl: z.string().min(1).optional(),
        expiresAt: z.number().int().positive(),
      })
      .optional(),
  })
  .nullable();

export type HostEnrollmentCommandResponse = z.infer<
  typeof hostEnrollmentCommandResponseSchema
>;

export const hostReconnectResponseSchema = z
  .object({
    command: z.string().min(1),
    windowsCommand: z.string().min(1),
    expiresAt: z.number().int().positive(),
    hostId: z.string().min(1),
  })
  .strict();

export type HostReconnectResponse = z.infer<typeof hostReconnectResponseSchema>;

export const createHostJoinCodeResponseSchema = z.object({
  joinCode: z.string().min(1),
  hostId: z.string().min(1),
  expiresAt: z.number().int().positive(),
});

export type CreateHostJoinCodeResponse = z.infer<
  typeof createHostJoinCodeResponseSchema
>;

export const updateHostRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
  })
  .strict();

export type UpdateHostRequest = z.infer<typeof updateHostRequestSchema>;

export const updateHostPermissionCeilingRequestSchema = z
  .object({
    maxPermissionMode: permissionModeSchema,
  })
  .strict();

export type UpdateHostPermissionCeilingRequest = z.infer<
  typeof updateHostPermissionCeilingRequestSchema
>;

export const updateHostAvailabilityRequestSchema = z
  .object({
    availability: hostAvailabilitySchema,
  })
  .strict();

export type UpdateHostAvailabilityRequest = z.infer<
  typeof updateHostAvailabilityRequestSchema
>;

export const updateHostExecutionRequestSchema = z
  .object({
    executionEnabled: z.boolean(),
  })
  .strict();

export type UpdateHostExecutionRequest = z.infer<
  typeof updateHostExecutionRequestSchema
>;

export const updateHostSharingRequestSchema = z
  .object({
    audience: hostSharingAudienceSchema,
    allowedUserIds: z.array(z.string().min(1)).max(200),
  })
  .strict();

export type UpdateHostSharingRequest = z.infer<
  typeof updateHostSharingRequestSchema
>;

export const hostActionResponseSchema = z
  .object({ ok: z.literal(true) })
  .strict();

export type HostActionResponse = z.infer<typeof hostActionResponseSchema>;

export const hostRetryUpdateResponseSchema = hostActionResponseSchema;

export type HostRetryUpdateResponse = z.infer<
  typeof hostRetryUpdateResponseSchema
>;

export const hostPathsExistRequestSchema = pathsExistRequestSchema;

export type HostPathsExistRequest = PathsExistRequest;

export type HostPathsExistResponse = PathsExistResponse;

export const hostRtkInstallRequestSchema = z
  .object({
    configureHooks: z.boolean().optional(),
  })
  .strict();

export type HostRtkInstallRequest = z.infer<typeof hostRtkInstallRequestSchema>;

export type HostRtkStatusResponse =
  HostDaemonOnlineRpcResult<"host.rtk_status">;

export type HostRtkInstallResponse =
  HostDaemonOnlineRpcResult<"host.rtk_install">;

export type {
  MacosPermissionCaughtIssue,
  MacosPermissionCaughtSource,
  MacosPermissionKind,
};

export type HostMacosPermissionsResponse =
  HostDaemonOnlineRpcResult<"host.macos_permissions"> & {
    caughtIssues: MacosPermissionCaughtIssue[];
    launchAgentRepair: {
      pendingWhenIdle: boolean;
      activeThreadCount: number;
      queue?: { scope: "coordinator" | "machine"; paused: boolean };
    };
  };

export const hostMacosLaunchAgentRepairRequestSchema = z
  .object({
    mode: z.enum(["auto", "now", "drain", "cancel"]).default("auto"),
  })
  .strict();

export type HostMacosLaunchAgentRepairRequest = z.infer<
  typeof hostMacosLaunchAgentRepairRequestSchema
>;

export type HostMacosLaunchAgentRepairResponse =
  | {
      status: "cancelled" | "draining";
      launchAgentRepair: HostMacosPermissionsResponse["launchAgentRepair"];
    }
  | {
      status: "restarting" | "scheduled_when_idle" | "already_configured";
      activeThreadCount: number;
      plistPath: string;
      label: string;
      appBundlePath: string;
    };

export const hostMacosOpenPrivacySettingsRequestSchema = z
  .object({
    permission: z.union([macosPermissionKindSchema, z.literal("workerSetup")]),
  })
  .strict();

export type HostMacosOpenPrivacySettingsRequest = z.infer<
  typeof hostMacosOpenPrivacySettingsRequestSchema
>;

export type HostMacosOpenPrivacySettingsResponse = {
  opened: boolean;
};

export const hostMacosDismissPermissionRequestSchema = z
  .object({
    permission: macosPermissionKindSchema.optional(),
  })
  .strict();

export type HostMacosDismissPermissionRequest = z.infer<
  typeof hostMacosDismissPermissionRequestSchema
>;

export type HostMacosDismissPermissionResponse = {
  dismissed: number;
};

export type {
  MacosSpotlightBackupInfo,
  MacosSpotlightCandidateFolder,
  MacosSpotlightFolderCategory,
  MacosSpotlightIndexingState,
};

export type HostMacosSpotlightResponse =
  HostDaemonOnlineRpcResult<"host.macos_spotlight">;

export const hostMacosSpotlightApplyRequestSchema = z
  .object({
    paths: z.array(z.string().min(1)).max(256).optional(),
    enableIndexing: z.boolean().default(true),
    rebuildIndex: z.boolean().default(false),
  })
  .strict();

export type HostMacosSpotlightApplyRequest = z.infer<
  typeof hostMacosSpotlightApplyRequestSchema
>;

export type HostMacosSpotlightApplyResponse =
  HostDaemonOnlineRpcResult<"host.macos_spotlight.apply">;

export const hostMacosSpotlightRestoreRequestSchema = z
  .object({
    backupPath: z.string().min(1).optional(),
  })
  .strict();

export type HostMacosSpotlightRestoreRequest = z.infer<
  typeof hostMacosSpotlightRestoreRequestSchema
>;

export type HostMacosSpotlightRestoreResponse =
  HostDaemonOnlineRpcResult<"host.macos_spotlight.restore">;

export type HostMacosOpenSpotlightSettingsResponse =
  HostDaemonOnlineRpcResult<"host.macos_spotlight.open_settings">;

export type HostProviderCliDetectionResponse =
  HostDaemonOnlineRpcResult<"host.detect_provider_clis"> & {
    acpPluginId: "omnyo--provider-acp-next" | null;
  };

export const hostPickFolderRequestSchema = z
  .object({
    clientHostId: z.string().min(1),
  })
  .strict();

export type HostPickFolderRequest = z.infer<typeof hostPickFolderRequestSchema>;

export type HostPickFolderResponse = PickFolderResponse;

export type HostProviderCliStatusResponse = Record<
  string,
  ProviderCliStatusResponse[string] & { startupUpdateError?: string }
>;

export const hostProviderCliInstallRequestSchema =
  providerCliInstallRequestSchema;

export type HostProviderCliInstallRequest = ProviderCliInstallRequest;

export const hostProviderCliInstallEventSchema = providerCliInstallEventSchema;

export type HostProviderCliInstallEvent = ProviderCliInstallEvent;

export const hostMacosSpotlightQuerySchema = z.object({
  onboarding: z.literal("true").optional(),
});

export const hostListQuerySchema = z.object({
  includeCreating: z.enum(["true", "false"]).optional(),
  type: hostTypeSchema.optional(),
});

export type HostListQuery = z.input<typeof hostListQuerySchema>;

export type HostDirectAccessCoordinatorStatus = {
  held: boolean;
  phase:
    | "idle"
    | "reserving"
    | "probing"
    | "release-uncertain"
    | "awaiting-primary"
    | "retirement-pending";
  instanceId: string;
  sessionId: string | null;
  ownerFingerprint: string | null;
};

type DirectAccessUnavailable = {
  status: "unavailable";
  code: string;
  message: string;
};

export type HostDirectAccessStatus =
  | {
      status: "available";
      coordinator: HostDirectAccessCoordinatorStatus;
      worker:
        | ({
            status: "available";
          } & HostDaemonOnlineRpcResult<"server_access.inspect_direct_probe">)
        | DirectAccessUnavailable;
    }
  | DirectAccessUnavailable;

export type HostGetResponse = Host & {
  connectMachineId: string | null;
  threadStorageRootPath: string | null;
  directAccess: HostDirectAccessStatus;
};

export type HostHousekeepingResponse =
  HostDaemonOnlineRpcResult<"host.housekeeping.status">;
