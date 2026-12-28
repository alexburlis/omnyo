import {
  antigravityLoginRequestSchema,
  type AntigravityLoginResult,
  type Host,
  type MachineHealth,
} from "@omnyo/domain";
import {
  binaryResponse,
  deleteRoute,
  getRoute,
  jsonRequest,
  jsonResponse,
  optionalQueryRequest,
  patchRoute,
  postRoute,
  queryRequest,
  textResponse,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  desktopBrowserAcquireRequestSchema,
  desktopBrowserCookieSyncConfigureRequestSchema,
  desktopBrowserCreateRequestSchema,
  desktopBrowserHostRequestSchema,
  desktopBrowserImportCookiesRequestSchema,
  desktopBrowserInstanceRequestSchema,
  desktopBrowserLeaseRequestSchema,
  desktopBrowserScopeSchema,
  desktopBrowserTabRequestSchema,
  desktopRendererProfileRequestSchema,
  type ExperimentalDesktopBrowserCapture,
  type ExperimentalDesktopBrowserConnection,
  type ExperimentalDesktopBrowserCookieSyncStatus,
  type ExperimentalDesktopBrowserCreated,
  type ExperimentalDesktopBrowserImportOutcome,
  type ExperimentalDesktopBrowserImportSources,
  type ExperimentalDesktopBrowserInstances,
  type ExperimentalDesktopBrowserLease,
  type ExperimentalDesktopBrowserTabs,
  type ExperimentalDesktopRendererProfile,
} from "../api/desktop-browsers.js";
import {
  crossProjectCommandsSchema,
  machineAccessAutomaticSchema,
  machineAccessQuerySchema,
  machineAccessDecisionSchema,
  machineAccessAuthorizationSchema,
  machineAccessRevocationSchema,
  type MachineAccessState,
} from "../api/machine-access.js";
import type { HostHousekeepingResponse } from "../api/hosts.js";
import {
  acquireUpdateHoldSchema,
  prepareMaintenanceSchema,
  releaseHoldSchema,
  type MaintenanceAcquireResult,
  type MaintenancePrepareResult,
  type MaintenanceReleaseResult,
  type MaintenanceStatus,
  type ServerRuntimeIdentity,
} from "../api/server-maintenance.js";
import {
  serverMoveCheckRequestSchema,
  serverMoveStartRequestSchema,
  type DeleteOldServerCopyResponse,
  type ServerMoveCheckResponse,
  type ServerMoveStatus,
  type ServerMoveStatusResponse,
} from "../api/server-move.js";
import {
  createHostJoinCodeRequestSchema,
  createMachineRequestSchema,
  fileThumbnailQuerySchema,
  hostCloneDefaultPathQuerySchema,
  hostDirectoryQuerySchema,
  hostListQuerySchema,
  hostMacosSpotlightQuerySchema,
  hostMacosDismissPermissionRequestSchema,
  hostMacosLaunchAgentRepairRequestSchema,
  hostMacosOpenPrivacySettingsRequestSchema,
  hostMacosSpotlightApplyRequestSchema,
  hostMacosSpotlightRestoreRequestSchema,
  hostPathsExistRequestSchema,
  hostPickFolderRequestSchema,
  hostProviderCliInstallRequestSchema,
  hostRtkInstallRequestSchema,
  updateHostAvailabilityRequestSchema,
  updateHostExecutionRequestSchema,
  updateHostSharingRequestSchema,
  updateHostPermissionCeilingRequestSchema,
  updateHostRequestSchema,
  type CreateHostJoinCodeResponse,
  type HostActionResponse,
  type HostCloneDefaultPathResponse,
  type HostDirectoryListing,
  type HostDiscoveredReposResponse,
  type HostEnrollmentCommandResponse,
  type HostGetResponse,
  type HostMacosDismissPermissionResponse,
  type HostMacosLaunchAgentRepairResponse,
  type HostMacosOpenPrivacySettingsResponse,
  type HostMacosOpenSpotlightSettingsResponse,
  type HostMacosSpotlightApplyResponse,
  type HostMacosSpotlightResponse,
  type HostMacosSpotlightRestoreResponse,
  type HostPathsExistResponse,
  type HostPickFolderResponse,
  type HostProviderCliDetectionResponse,
  type HostProviderCliInstallEvent,
  type HostProviderCliStatusResponse,
  type HostReconnectResponse,
  type HostRetryUpdateResponse,
  type HostRtkInstallResponse,
  type HostRtkStatusResponse,
  type HostMacosPermissionsResponse,
} from "../api-types.js";

export const desktopBrowsersRoutes = {
  profileRenderer: postRoute(
    "/desktop-browsers/profile-renderer",
    jsonRequest(desktopRendererProfileRequestSchema),
    jsonResponse<ExperimentalDesktopRendererProfile>(),
  ),
  listInstances: postRoute(
    "/desktop-browsers/instances",
    jsonRequest(desktopBrowserHostRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserInstances>(),
  ),
  listTabs: postRoute(
    "/desktop-browsers/tabs",
    jsonRequest(desktopBrowserScopeSchema),
    jsonResponse<ExperimentalDesktopBrowserTabs>(),
  ),
  createTab: postRoute(
    "/desktop-browsers/create",
    jsonRequest(desktopBrowserCreateRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserCreated>(),
  ),
  acquireControl: postRoute(
    "/desktop-browsers/acquire",
    jsonRequest(desktopBrowserAcquireRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserLease>(),
  ),
  openConnection: postRoute(
    "/desktop-browsers/connection",
    jsonRequest(desktopBrowserLeaseRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserConnection>(),
  ),
  releaseControl: postRoute(
    "/desktop-browsers/release",
    jsonRequest(desktopBrowserLeaseRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  closeTab: postRoute(
    "/desktop-browsers/close",
    jsonRequest(desktopBrowserTabRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  revealTab: postRoute(
    "/desktop-browsers/reveal",
    jsonRequest(desktopBrowserTabRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  captureTab: postRoute(
    "/desktop-browsers/capture",
    jsonRequest(desktopBrowserTabRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserCapture>(),
  ),
  listImportSources: postRoute(
    "/desktop-browsers/import-sources",
    jsonRequest(desktopBrowserInstanceRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserImportSources>(),
  ),
  importCookies: postRoute(
    "/desktop-browsers/import-cookies",
    jsonRequest(desktopBrowserImportCookiesRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserImportOutcome>(),
  ),
  cookieSyncStatus: postRoute(
    "/desktop-browsers/cookie-sync-status",
    jsonRequest(desktopBrowserInstanceRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserCookieSyncStatus>(),
  ),
  configureCookieSync: postRoute(
    "/desktop-browsers/cookie-sync-configure",
    jsonRequest(desktopBrowserCookieSyncConfigureRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserCookieSyncStatus>(),
  ),
  runCookieSync: postRoute(
    "/desktop-browsers/cookie-sync-run",
    jsonRequest(desktopBrowserInstanceRequestSchema),
    jsonResponse<ExperimentalDesktopBrowserCookieSyncStatus>(),
  ),
};

export const machineAccessRoutes = {
  list: getRoute(
    "/machine-access",
    optionalQueryRequest(machineAccessQuerySchema),
    jsonResponse<MachineAccessState>(),
  ),
  crossProject: postRoute(
    "/machine-access/cross-project",
    jsonRequest(crossProjectCommandsSchema),
    jsonResponse<{ ok: true }>(),
  ),
  decide: postRoute(
    "/machine-access/decide",
    jsonRequest(machineAccessDecisionSchema),
    jsonResponse<{ ok: true }>(),
  ),
  automatic: postRoute(
    "/machine-access/automatic",
    jsonRequest(machineAccessAutomaticSchema),
    jsonResponse<{ ok: true }>(),
  ),
  authorize: postRoute(
    "/machine-access/authorize",
    jsonRequest(machineAccessAuthorizationSchema),
    jsonResponse<{ ok: true }>(),
  ),
  revoke: postRoute(
    "/machine-access/revoke",
    jsonRequest(machineAccessRevocationSchema),
    jsonResponse<{ ok: true }>(),
  ),
};

export const hostsRoutes = {
  convertToDirect: postRoute(
    "/hosts/:id/direct-access",
    jsonResponse<{
      hostId: string;
      providerId: "direct";
      retirementPending: boolean;
    }>(),
  ),
  create: postRoute(
    "/hosts",
    jsonRequest(createMachineRequestSchema),
    jsonResponse<Host>({ status: 201 }),
  ),
  createJoinCode: postRoute(
    "/hosts/join-codes",
    jsonRequest(createHostJoinCodeRequestSchema),
    jsonResponse<CreateHostJoinCodeResponse>({ status: 201 }),
  ),
  list: getRoute(
    "/hosts",
    optionalQueryRequest(hostListQuerySchema),
    jsonResponse<Host[]>(),
  ),
  health: getRoute("/hosts/health", jsonResponse<{ hosts: MachineHealth[] }>()),
  get: getRoute("/hosts/:id", jsonResponse<HostGetResponse>()),
  enrollmentCommand: getRoute(
    "/hosts/:id/enrollment-command",
    jsonResponse<HostEnrollmentCommandResponse>(),
  ),
  reconnect: postRoute(
    "/hosts/:id/reconnect-commands",
    jsonResponse<HostReconnectResponse>({ status: 201 }),
  ),
  update: patchRoute(
    "/hosts/:id",
    jsonRequest(updateHostRequestSchema),
    jsonResponse<Host>(),
  ),
  updatePermissionCeiling: patchRoute(
    "/hosts/:id/permission-ceiling",
    jsonRequest(updateHostPermissionCeilingRequestSchema),
    jsonResponse<Host>(),
  ),
  updateAvailability: patchRoute(
    "/hosts/:id/availability",
    jsonRequest(updateHostAvailabilityRequestSchema),
    jsonResponse<Host>(),
  ),
  updateExecution: patchRoute(
    "/hosts/:id/execution",
    jsonRequest(updateHostExecutionRequestSchema),
    jsonResponse<Host>(),
  ),
  updateSharing: patchRoute(
    "/hosts/:id/sharing",
    jsonRequest(updateHostSharingRequestSchema),
    jsonResponse<Host>(),
  ),
  retryUpdate: postRoute(
    "/hosts/:id/retry-update",
    jsonResponse<HostRetryUpdateResponse>(),
  ),
  reconcile: postRoute(
    "/hosts/:id/reconcile",
    jsonResponse<Host, 202>({ status: 202 }),
  ),
  suspend: postRoute(
    "/hosts/:id/suspend",
    jsonResponse<Host, 202>({ status: 202 }),
  ),
  resume: postRoute(
    "/hosts/:id/resume",
    jsonResponse<Host, 202>({ status: 202 }),
  ),
  retryCleanup: postRoute(
    "/hosts/:id/retry-cleanup",
    jsonResponse<HostActionResponse>(),
  ),
  delete: deleteRoute("/hosts/:id", jsonResponse<{ ok: true }>()),
  directory: getRoute(
    "/hosts/:id/directory",
    queryRequest(hostDirectoryQuerySchema),
    jsonResponse<HostDirectoryListing>(),
  ),
  housekeeping: getRoute(
    "/hosts/:id/housekeeping",
    jsonResponse<HostHousekeepingResponse>(),
  ),
  discoveredRepos: getRoute(
    "/hosts/:id/discovered-repos",
    jsonResponse<HostDiscoveredReposResponse>(),
  ),
  file: getRoute(
    "/hosts/:id/files/:filePath{.+}",
    optionalQueryRequest(fileThumbnailQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
  cloneDefaultPath: getRoute(
    "/hosts/:id/clone-default-path",
    queryRequest(hostCloneDefaultPathQuerySchema),
    jsonResponse<HostCloneDefaultPathResponse>(),
  ),
  pathsExist: postRoute(
    "/hosts/:id/paths/exist",
    jsonRequest(hostPathsExistRequestSchema),
    jsonResponse<HostPathsExistResponse>(),
  ),
  rtkStatus: getRoute(
    "/hosts/:id/tools/rtk",
    jsonResponse<HostRtkStatusResponse>(),
  ),
  rtkInstall: postRoute(
    "/hosts/:id/tools/rtk/install",
    jsonRequest(hostRtkInstallRequestSchema),
    jsonResponse<HostRtkInstallResponse>(),
  ),
  macosPermissions: getRoute(
    "/hosts/:id/macos-permissions",
    jsonResponse<HostMacosPermissionsResponse>(),
  ),
  repairMacosLaunchAgent: postRoute(
    "/hosts/:id/macos-permissions/repair-launch-agent",
    jsonRequest(hostMacosLaunchAgentRepairRequestSchema),
    jsonResponse<HostMacosLaunchAgentRepairResponse>(),
  ),
  openMacosPrivacySettings: postRoute(
    "/hosts/:id/macos-permissions/open-settings",
    jsonRequest(hostMacosOpenPrivacySettingsRequestSchema),
    jsonResponse<HostMacosOpenPrivacySettingsResponse>(),
  ),
  dismissMacosPermissionIssue: postRoute(
    "/hosts/:id/macos-permissions/dismiss",
    jsonRequest(hostMacosDismissPermissionRequestSchema),
    jsonResponse<HostMacosDismissPermissionResponse>(),
  ),
  macosSpotlight: getRoute(
    "/hosts/:id/macos-spotlight",
    optionalQueryRequest(hostMacosSpotlightQuerySchema),
    jsonResponse<HostMacosSpotlightResponse>(),
  ),
  applyMacosSpotlight: postRoute(
    "/hosts/:id/macos-spotlight/apply",
    jsonRequest(hostMacosSpotlightApplyRequestSchema),
    jsonResponse<HostMacosSpotlightApplyResponse>(),
  ),
  restoreMacosSpotlight: postRoute(
    "/hosts/:id/macos-spotlight/restore",
    jsonRequest(hostMacosSpotlightRestoreRequestSchema),
    jsonResponse<HostMacosSpotlightRestoreResponse>(),
  ),
  openMacosSpotlightSettings: postRoute(
    "/hosts/:id/macos-spotlight/open-settings",
    jsonResponse<HostMacosOpenSpotlightSettingsResponse>(),
  ),
  pickFolder: postRoute(
    "/hosts/:id/pick-folder",
    jsonRequest(hostPickFolderRequestSchema),
    jsonResponse<HostPickFolderResponse>(),
  ),
  antigravityLogin: postRoute(
    "/hosts/:id/antigravity-login",
    jsonRequest(antigravityLoginRequestSchema),
    jsonResponse<AntigravityLoginResult>(),
  ),
  providerCliStatus: getRoute(
    "/hosts/:id/provider-clis/status",
    jsonResponse<HostProviderCliStatusResponse>(),
  ),
  detectProviderClis: getRoute(
    "/hosts/:id/provider-clis/detect",
    jsonResponse<HostProviderCliDetectionResponse>(),
  ),
  providerCliInstall: postRoute(
    "/hosts/:id/provider-clis/install",
    jsonRequest(hostProviderCliInstallRequestSchema),
    textResponse<HostProviderCliInstallEvent>(),
  ),
  deleteOldServerCopy: deleteRoute(
    "/hosts/:id/old-server-copy",
    jsonResponse<DeleteOldServerCopyResponse>(),
  ),
};

export const serverRoutes = {
  maintenancePrepare: postRoute(
    "/server/maintenance/prepare",
    jsonRequest(prepareMaintenanceSchema),
    jsonResponse<MaintenancePrepareResult>(),
  ),
  maintenanceStatus: getRoute(
    "/server/maintenance",
    jsonResponse<MaintenanceStatus>(),
  ),
  runtimeIdentity: getRoute(
    "/server/runtime",
    jsonResponse<ServerRuntimeIdentity>(),
  ),
  maintenanceAcquire: postRoute(
    "/server/maintenance/acquire",
    jsonRequest(acquireUpdateHoldSchema),
    jsonResponse<MaintenanceAcquireResult>(),
  ),
  maintenanceRelease: postRoute(
    "/server/maintenance/release",
    jsonRequest(releaseHoldSchema),
    jsonResponse<MaintenanceReleaseResult>(),
  ),
  checkMove: postRoute(
    "/server/move/check",
    jsonRequest(serverMoveCheckRequestSchema),
    jsonResponse<ServerMoveCheckResponse>(),
  ),
  startMove: postRoute(
    "/server/move",
    jsonRequest(serverMoveStartRequestSchema),
    jsonResponse<ServerMoveStatus>(),
  ),
  moveStatus: getRoute(
    "/server/move",
    jsonResponse<ServerMoveStatusResponse>(),
  ),
  cancelMove: postRoute(
    "/server/move/cancel",
    jsonResponse<ServerMoveStatus>(),
  ),
  export: postRoute("/server/export", binaryResponse<Uint8Array>()),
};
