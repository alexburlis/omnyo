import {
  appKeybindingOverridesSchema,
  appSettingsUpdateSchema,
  appThemeSelectionSchema,
  experimentUpdatesSchema,
  type AppKeybindingOverrides,
  type AppSettings,
  type AppTheme,
  type Experiments,
} from "@omnyo/domain";
import {
  productUsageErasureSchema,
  usageConsentRequestSchema,
  type UsageConsentResponse,
  type UsagePreview,
  type UsageStatus,
} from "@omnyo/domain/usage-telemetry";
import type { ProviderUsageResponse } from "@omnyo/host-daemon-contract";
import {
  binaryResponse,
  defineRoute,
  deleteRoute,
  formRequest,
  getRoute,
  jsonRequest,
  jsonResponse,
  optionalQueryRequest,
  postRoute,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import { attachmentDiagnosticSchema } from "../api/attachment-diagnostics.js";
import { bootQuerySchema, type BootResponse } from "../api/boot.js";
import {
  machineEnvironmentDeleteSchema,
  machineEnvironmentSetSchema,
  type MachineEnvironmentList,
} from "../api/machine-environment.js";
import {
  bugReportRequestSchema,
  machineEnvironmentReplaceSchema,
  recordTelemetryEventRequestSchema,
  setAiServiceSelectionRequestSchema,
  systemClaudeProfilesRequestSchema,
  systemProviderEnabledRequestSchema,
  testAiServiceRequestSchema,
  type BugReportResponse,
  type SystemAiServicesResponse,
  type SystemClaudeProfilesResult,
  type SystemProviderCatalogEntry,
  type TestAiServiceResponse,
} from "../api/system.js";
import {
  updateUiPreferenceRequestSchema,
  type UiPreferenceResponse,
  type UiPreferencesResponse,
} from "../api/ui-preferences.js";
import { voiceDiagnosticSchema } from "../api/voice-diagnostics.js";
import type { WebAssetManifest } from "../api/web-assets.js";
import {
  webUpdateAbortSchema,
  webUpdateApplySchema,
  webUpdateBeginSchema,
  webUpdateRollbackSchema,
  webUpdateUploadBatchSchema,
  webUpdateUploadSchema,
  type WebUpdateStatus,
} from "../api/web-update.js";
import {
  systemAppUpdateAcknowledgeRequestSchema,
  systemAppUpdateApplyRequestSchema,
  mobileUpdateLoginCodeSchema,
  systemAppUpdateQuerySchema,
  systemCliSkillsStatusQuerySchema,
  systemEnvironmentProvidersQuerySchema,
  systemExecutionOptionsQuerySchema,
  systemInstallCliSkillsRequestSchema,
  systemProvidersQuerySchema,
  systemUsageLimitsQuerySchema,
  systemVersionQuerySchema,
  type SystemAppUpdateStatus,
  type SystemAttentionResponse,
  type SystemCliSkillsStatusResponse,
  type SystemConfigReloadResponse,
  type SystemConfigResponse,
  type SystemEnvironmentProvidersResponse,
  type SystemExecutionOptionsResponse,
  type SystemInstallCliSkillsResponse,
  type SystemMachineProvidersResponse,
  type SystemProviderInfo,
  type SystemProviderStatesResponse,
  type SystemVersionResponse,
  type SystemVoiceTranscriptionForm,
  type SystemVoiceTranscriptionResponse,
  type ThemeCatalogResponse,
} from "../api-types.js";
import type { ApiError } from "../errors.js";

export const systemRoutes = {
  setMachineEnvironmentVariable: postRoute(
    "/settings/machine-environment",
    jsonRequest(machineEnvironmentSetSchema),
    jsonResponse<MachineEnvironmentList>(),
  ),
  deleteMachineEnvironmentVariable: deleteRoute(
    "/settings/machine-environment",
    jsonRequest(machineEnvironmentDeleteSchema),
    jsonResponse<MachineEnvironmentList>(),
  ),
  machineEnvironment: getRoute(
    "/settings/machine-environment",
    jsonResponse<MachineEnvironmentList>(),
  ),
  replaceMachineEnvironment: defineRoute({
    path: "/settings/machine-environment",
    method: "put",
    request: jsonRequest(machineEnvironmentReplaceSchema),
    response: jsonResponse<MachineEnvironmentList>(),
  }),
  attention: getRoute(
    "/system/attention",
    jsonResponse<SystemAttentionResponse>(),
  ),
  boot: getRoute(
    "/boot",
    optionalQueryRequest(bootQuerySchema),
    jsonResponse<BootResponse>(),
  ),
  webAssets: getRoute("/system/web-assets", jsonResponse<WebAssetManifest>()),
  config: getRoute("/system/config", jsonResponse<SystemConfigResponse>()),
  aiServices: getRoute(
    "/system/ai-services",
    jsonResponse<SystemAiServicesResponse>(),
  ),
  setAiServiceSelection: defineRoute({
    path: "/system/ai-services/selection",
    method: "put",
    request: jsonRequest(setAiServiceSelectionRequestSchema),
    response: jsonResponse<SystemAiServicesResponse>(),
  }),
  testAiService: postRoute(
    "/system/ai-services/test",
    jsonRequest(testAiServiceRequestSchema),
    jsonResponse<TestAiServiceResponse>(),
  ),
  usageStatus: getRoute("/system/usage", jsonResponse<UsageStatus>()),
  usageConsent: postRoute(
    "/system/usage/consent",
    jsonRequest(usageConsentRequestSchema),
    jsonResponse<UsageConsentResponse>(),
  ),
  usageErase: postRoute(
    "/system/usage/erase",
    jsonRequest(productUsageErasureSchema),
    jsonResponse<UsageStatus>(),
  ),
  usagePreview: getRoute("/system/usage/preview", jsonResponse<UsagePreview>()),
  recordTelemetryEvent: postRoute(
    "/system/telemetry/events",
    jsonRequest(recordTelemetryEventRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  reportBug: postRoute(
    "/system/bug-reports",
    jsonRequest(bugReportRequestSchema),
    jsonResponse<BugReportResponse>(),
  ),
  generalSettings: defineRoute({
    path: "/settings/general",
    method: "put",
    request: jsonRequest(appSettingsUpdateSchema),
    response: jsonResponse<
      AppSettings & { showUnhandledProviderEvents?: boolean }
    >(),
  }),
  keyboardSettings: defineRoute({
    path: "/settings/keyboard",
    method: "put",
    request: jsonRequest(appKeybindingOverridesSchema),
    response: jsonResponse<AppKeybindingOverrides>(),
  }),
  experiments: defineRoute({
    path: "/settings/experiments",
    method: "put",
    request: jsonRequest(experimentUpdatesSchema),
    response: jsonResponse<Experiments>(),
  }),
  appearance: defineRoute({
    path: "/settings/appearance",
    method: "put",
    request: jsonRequest(appThemeSelectionSchema),
    response: jsonResponse<AppTheme>(),
  }),
  uiPreferences: getRoute(
    "/preferences/ui",
    jsonResponse<UiPreferencesResponse>(),
  ),
  updateUiPreference: defineRoute({
    path: "/preferences/ui/:key",
    method: "put",
    request: jsonRequest(updateUiPreferenceRequestSchema),
    response: [
      jsonResponse<UiPreferenceResponse>(),
      jsonResponse<ApiError>({ status: 404 }),
      jsonResponse<ApiError>({ status: 409 }),
    ],
  }),
  resetUiPreference: deleteRoute("/preferences/ui/:key", [
    jsonResponse<UiPreferenceResponse>(),
    jsonResponse<ApiError>({ status: 404 }),
  ]),
  themes: getRoute("/settings/themes", jsonResponse<ThemeCatalogResponse>()),
  resolveTheme: getRoute("/settings/themes/:id", jsonResponse<AppTheme>()),
  reloadConfig: postRoute(
    "/system/config/reload",
    jsonResponse<SystemConfigReloadResponse>(),
  ),
  cliSkillsStatus: getRoute(
    "/system/cli-skills",
    optionalQueryRequest(systemCliSkillsStatusQuerySchema),
    jsonResponse<SystemCliSkillsStatusResponse>(),
  ),
  installCliSkills: postRoute(
    "/system/cli-skills/install",
    jsonRequest(systemInstallCliSkillsRequestSchema),
    jsonResponse<SystemInstallCliSkillsResponse>(),
  ),
  executionOptions: getRoute(
    "/system/execution-options",
    optionalQueryRequest(systemExecutionOptionsQuerySchema),
    jsonResponse<SystemExecutionOptionsResponse>(),
  ),
  environmentProviders: getRoute(
    "/system/environment-providers",
    optionalQueryRequest(systemEnvironmentProvidersQuerySchema),
    jsonResponse<SystemEnvironmentProvidersResponse>(),
  ),
  machineProviders: getRoute(
    "/system/machine-providers",
    jsonResponse<SystemMachineProvidersResponse>(),
  ),
  providers: getRoute(
    "/system/providers",
    optionalQueryRequest(systemProvidersQuerySchema),
    jsonResponse<SystemProviderInfo[]>(),
  ),
  claudeProfiles: postRoute(
    "/system/providers/claude-profiles",
    jsonRequest(systemClaudeProfilesRequestSchema),
    jsonResponse<SystemClaudeProfilesResult>(),
  ),
  providerCatalog: getRoute(
    "/system/providers/catalog",
    jsonResponse<SystemProviderCatalogEntry[]>(),
  ),
  providerEnabled: defineRoute({
    path: "/system/providers/:id/enabled",
    method: "put",
    request: jsonRequest(systemProviderEnabledRequestSchema),
    response: jsonResponse<SystemProviderCatalogEntry[]>(),
  }),
  providerLogo: getRoute(
    "/system/providers/:id/logo",
    binaryResponse<Uint8Array>(),
  ),
  providerStates: getRoute(
    "/system/providers/state",
    optionalQueryRequest(systemProvidersQuerySchema),
    jsonResponse<SystemProviderStatesResponse>(),
  ),
  usageLimits: getRoute(
    "/system/usage-limits",
    optionalQueryRequest(systemUsageLimitsQuerySchema),
    jsonResponse<ProviderUsageResponse>(),
  ),
  attachmentDiagnostic: postRoute(
    "/system/attachment-diagnostic",
    jsonRequest(attachmentDiagnosticSchema),
    jsonResponse<{ ok: true }>(),
  ),
  voiceDiagnostic: postRoute(
    "/system/voice-diagnostic",
    jsonRequest(voiceDiagnosticSchema),
    jsonResponse<{ ok: true }>(),
  ),
  voiceTranscription: postRoute(
    "/system/voice-transcription",
    formRequest<SystemVoiceTranscriptionForm>(),
    jsonResponse<SystemVoiceTranscriptionResponse>(),
  ),
  voicePrepare: postRoute(
    "/system/voice-transcription/prepare",
    jsonResponse<{ ok: true }>(),
  ),
  version: getRoute(
    "/system/version",
    optionalQueryRequest(systemVersionQuerySchema),
    jsonResponse<SystemVersionResponse>(),
  ),
  webUpdateStatus: getRoute(
    "/system/web-update",
    jsonResponse<WebUpdateStatus>(),
  ),
  webUpdateBegin: postRoute(
    "/system/web-update/begin",
    jsonRequest(webUpdateBeginSchema),
    jsonResponse<{ uploadId: string; missingPaths?: string[] }>(),
  ),
  webUpdateUpload: postRoute(
    "/system/web-update/upload",
    jsonRequest(webUpdateUploadSchema),
    jsonResponse<{ ok: true }>(),
  ),
  webUpdateUploadBatch: postRoute(
    "/system/web-update/upload-batch",
    jsonRequest(webUpdateUploadBatchSchema),
    jsonResponse<{ ok: true; uploaded: number }>(),
  ),
  webUpdateApply: postRoute(
    "/system/web-update/apply",
    jsonRequest(webUpdateApplySchema),
    jsonResponse<WebUpdateStatus>(),
  ),
  webUpdateAbort: postRoute(
    "/system/web-update/abort",
    jsonRequest(webUpdateAbortSchema),
    jsonResponse<{ ok: true }>(),
  ),
  webUpdateRollback: postRoute(
    "/system/web-update/rollback",
    jsonRequest(webUpdateRollbackSchema),
    jsonResponse<WebUpdateStatus>(),
  ),
  mobileUpdateLogin: getRoute(
    "/system/app-update/mobile-login",
    jsonResponse<{ signedIn: boolean }>(),
  ),
  startMobileUpdateLogin: postRoute(
    "/system/app-update/mobile-login/start",
    jsonResponse<{ code: string }>(),
  ),
  confirmMobileUpdateLogin: postRoute(
    "/system/app-update/mobile-login/confirm",
    jsonRequest(mobileUpdateLoginCodeSchema),
    jsonResponse<{ ok: true }>(),
  ),
  appUpdate: getRoute(
    "/system/app-update",
    optionalQueryRequest(systemAppUpdateQuerySchema),
    jsonResponse<SystemAppUpdateStatus>(),
  ),
  applyAppUpdate: postRoute(
    "/system/app-update/apply",
    jsonRequest(systemAppUpdateApplyRequestSchema),
    jsonResponse<SystemAppUpdateStatus>(),
  ),
  acknowledgeAppUpdate: postRoute(
    "/system/app-update/acknowledge",
    jsonRequest(systemAppUpdateAcknowledgeRequestSchema),
    jsonResponse<SystemAppUpdateStatus>(),
  ),
  cancelAppUpdate: postRoute(
    "/system/app-update/cancel",
    jsonResponse<SystemAppUpdateStatus>(),
  ),
};
