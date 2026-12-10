/**
 * `@omnyo/plugin-sdk/provider-bridge` — the published authoring surface for a provider
 * bridge.
 *
 * A provider bridge ships inside its plugin's `omnyo.host` artifact, and a host
 * artifact may not import private `@omnyo/*` workspace packages: an external
 * plugin cannot resolve them. Everything a bridge needs therefore has to be
 * reachable through this package, which is why this module exists — it is the
 * bridge half of the same facade the root export already is for
 * `PluginApi`/`@omnyo/domain` types.
 *
 * Curated by hand, never `export *`. The list below is the surface Omnyo promises
 * bridge authors; a name that is not here is Omnyo-internal and may move. It is
 * grouped the way a bridge consumes it:
 *
 *   1. the bridge entry contract (how a module declares itself a bridge),
 *   2. the protocol — request/notification vocabulary, the `thread/delta`
 *      grammar, and param schemas,
 *   3. the bridge kit — the authoring helpers (JSON-RPC framing, tool-call and
 *      interaction codecs, visibility, dialect-parsing helpers),
 *   4. the domain vocabulary the protocol's payloads reference.
 *
 * On (4): the protocol owns its own timeline vocabulary (the delta grammar in
 * section 2) — bridges no longer construct `ThreadEvent`s, so the domain
 * event vocabulary is NOT re-exported here. What remains from `@omnyo/domain` is
 * the command-plane and interaction surface the protocol's params are made of
 * (PromptInput, permission/interaction payloads, dynamic tools, rate limits,
 * reasoning levels) plus the enum/status types the delta shapes reference
 * (item status, turn status, plan steps, usage breakdowns). Those live in
 * `@omnyo/domain` — Omnyo's persisted vocabulary shared by the server, the app and
 * the runtime — so the SDK names them here and the published bundle inlines
 * them, exactly as the root export already does for `PromptInput` and
 * friends.
 *
 * Runtime, not stubs: unlike `@omnyo/plugin-sdk` and `@omnyo/plugin-sdk/host`
 * — whose host-artifact members are build-time stubs because their real
 * implementations belong to the server — everything here is pure schema and
 * pure helper code with no daemon-pinned behavior, so a bridge artifact simply
 * bundles it.
 */

// ---------------------------------------------------------------------------
// 1. The bridge entry contract
// ---------------------------------------------------------------------------

export {
  importLegacyOwnedToolNameV1 as experimental_importLegacyOwnedToolNameV1,
  LEGACY_BRIDGE_MCP_SERVER_V1 as experimental_LEGACY_BRIDGE_MCP_SERVER_V1,
} from "@omnyo/domain/legacy-tool-identity-v1";

export {
  PROVIDER_BRIDGE_EXPORT_NAME,
  experimental_defineProviderBridge,
} from "@omnyo/provider-bridge-protocol/bridge-kit";

export type {
  ProviderBridgeContext,
  ProviderBridgeDefinition,
  ProviderBridgeEntry,
} from "@omnyo/provider-bridge-protocol/bridge-kit";

// ---------------------------------------------------------------------------
// 2. The Provider Bridge Protocol
// ---------------------------------------------------------------------------

export {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  BRIDGE_NOTIFICATION_METHODS,
  BRIDGE_REQUEST_METHODS,
  PROVIDER_BRIDGE_PROTOCOL_VERSION,
  THREAD_DELTA_GRAMMAR_V2,
  THREAD_DELTA_GRAMMAR_V3,
  THREAD_DELTA_NOTIFICATION_METHOD,
  bridgeCapabilitiesSchema,
  bridgeGrammarVersionsSchema,
  bridgeSteerModeSchema,
  deltaBackgroundTaskShapeSchema,
  deltaDelegationShapeSchema,
  deltaExtensionShapeSchema,
  deltaFileChangeSchema,
  deltaFileReadShapeSchema,
  deltaItemKeySchema,
  deltaItemShapeSchema,
  deltaNoTurnFallbackSchema,
  deltaOutputChannelSchema,
  deltaPlanStepsShapeSchema,
  deltaPresentationSchema,
  deltaProgressSnapshotSchema,
  deltaSearchShapeSchema,
  deltaTextChannelSchema,
  providerRecoveryHintSchema,
  providerRecoveryNotificationSchema,
  bridgeErrorDataSchema,
  threadDeltaNotificationParamsSchema,
  threadDeltaSchema,
  initializeParamsSchema,
  modelListParamsSchema,
  providerHealthResultSchema,
  providerHealthSchema,
  providerInstallationActionKindSchema,
  providerInstallationActionSchema,
  providerInstallationCommandSchema,
  providerInstallationRunParamsSchema,
  providerInstallationStatusParamsSchema,
  providerInstallationRequirementSchema,
  providerInstallationRunResultSchema,
  providerInstallationSourceSchema,
  providerInstallationStatusSchema,
  providerInstallationVerificationSchema,
  providerMaintenanceParamsSchema,
  providerUsageResultSchema,
  providerUsageSchema,
  providerUsageWindowSchema,
  skillsConfigureParamsSchema,
  threadArchiveParamsSchema,
  threadDiscardParamsSchema,
  threadForkParamsSchema,
  threadGoalClearParamsSchema,
  threadSpeedSetParamsSchema,
  threadNameSetParamsSchema,
  threadResumeParamsSchema,
  threadStartParamsSchema,
  threadStopParamsSchema,
  threadUnarchiveParamsSchema,
  turnStartParamsSchema,
  turnSteerParamsSchema,
} from "@omnyo/provider-bridge-protocol";

export type {
  BridgeCapabilities,
  BridgeExecutionOptions,
  BridgeGrammarVersions,
  BridgeSteerMode,
  DeltaBackgroundTaskShape,
  DeltaDelegationShape,
  DeltaExtensionShape,
  DeltaFileChange,
  DeltaFileReadShape,
  DeltaItemKey,
  DeltaItemShape,
  DeltaItemShapeType,
  DeltaNoTurnFallback,
  DeltaOutputChannel,
  DeltaPlanStepsShape,
  DeltaPresentation,
  DeltaProgressSnapshot,
  DeltaSearchShape,
  DeltaTextChannel,
  ProviderRecoveryHint,
  ProviderRecoveryNotification,
  BridgeErrorData,
  ProviderHealth,
  ProviderHealthResult,
  ProviderInstallationAction,
  ProviderInstallationActionKind,
  ProviderInstallationCommand,
  ProviderInstallationRunParams,
  ProviderInstallationRunResult,
  ProviderInstallationRequirement,
  ProviderInstallationSource,
  ProviderInstallationStatus,
  ProviderInstallationStatusParams,
  ProviderInstallationVerification,
  ProviderMaintenanceParams,
  ProviderUsage,
  ProviderUsageResult,
  ProviderUsageWindow,
  InitializeResult,
  ThreadDelta,
  ThreadDeltaKind,
  ThreadDeltaNotificationParams,
} from "@omnyo/provider-bridge-protocol";

// ---------------------------------------------------------------------------
// 3. The bridge kit
// ---------------------------------------------------------------------------

export {
  COMPACTION_PRESENTATION as experimental_COMPACTION_PRESENTATION,
  REASONING_PRESENTATION as experimental_REASONING_PRESENTATION,
  ZERO_TOKEN_USAGE,
  addTokenUsage,
  bashArgsSchema,
  BridgeRecoveryError as experimental_BridgeRecoveryError,
  clampPercent as experimental_clampPercent,
  commandOutput as experimental_commandOutput,
  compareVersions as experimental_compareVersions,
  bridgeRequestEnvelopeSchema,
  buildBridgeChildEnv as experimental_buildBridgeChildEnv,
  buildBridgeToolCallContent as experimental_buildBridgeToolCallContent,
  buildShellEnvOverrides,
  classifyCommonSdkRawEvent as experimental_classifyCommonSdkRawEvent,
  createBridgeCommandDecoder as experimental_createBridgeCommandDecoder,
  createBridgeIo,
  createBridgeLineHandler,
  createBridgeRuntimeRequestBroker as experimental_createBridgeRuntimeRequestBroker,
  createPendingToolCallTracker,
  createProviderVisibilityMetadata,
  decodeBridgeJsonRpcResponse,
  decodeToolCallResponsePayload,
  downloadedInstallerCommand as experimental_downloadedInstallerCommand,
  errorEnvelopeSchema,
  experimental_isProviderBridgeRecording,
  experimental_recordProviderChildIo,
  extractResultText,
  fileReadPresentation as experimental_fileReadPresentation,
  filterBridgeChildEnvOverrides as experimental_filterBridgeChildEnvOverrides,
  formatCommand as experimental_formatCommand,
  getRawSdkMessage,
  getRecordProperty,
  getStringProperty,
  installationVerification as experimental_installationVerification,
  isBlockedBridgeChildEnvKey as experimental_isBlockedBridgeChildEnvKey,
  isPathWithinDirectory as experimental_isPathWithinDirectory,
  isRecord,
  jsonRpcEnvelopeSchema,
  mimeTypeFromExtension,
  normalizeProviderCommandOutput,
  npmCommand as experimental_npmCommand,
  npmGlobalInstallCommand as experimental_npmGlobalInstallCommand,
  npmGlobalInstallSource as experimental_npmGlobalInstallSource,
  npmLatestVersion as experimental_npmLatestVersion,
  planStepsPresentation as experimental_planStepsPresentation,
  presentationDetail as experimental_presentationDetail,
  presentationFileName as experimental_presentationFileName,
  presentationTitle as experimental_presentationTitle,
  probeNpmGlobalPackage as experimental_probeNpmGlobalPackage,
  readBoundedLines as experimental_readBoundedLines,
  readCliVersion as experimental_readCliVersion,
  resolveExecutablePath as experimental_resolveExecutablePath,
  runBridgeRequest,
  sdkMessageEnvelopeSchema,
  searchPresentation as experimental_searchPresentation,
  shouldAutoDenyInteractiveRequest,
  textBlockSchema,
  threadContextWindowUsageEnvelopeSchema,
  threadIdentityEnvelopeSchema,
  toNonNegativeNumber,
  toOptionalRecord,
  toOptionalString,
  toolPresentation as experimental_toolPresentation,
  versionFrom as experimental_versionFrom,
  webFetchPresentation as experimental_webFetchPresentation,
  webSearchPresentation as experimental_webSearchPresentation,
  withTitle as experimental_withTitle,
  withoutBridgeRuntimeEnv,
  ProviderRequestDecodeError,
  ProviderResponseEncodeError,
  STANDARD_BRIDGE_COMMAND_PARAMS as experimental_STANDARD_BRIDGE_COMMAND_PARAMS,
  buildHealthResult as experimental_buildHealthResult,
  buildInstallationRun as experimental_buildInstallationRun,
  buildInstallationStatus as experimental_buildInstallationStatus,
  canonicalEnvKey as experimental_canonicalEnvKey,
  classifyHttpErrorCategory as experimental_classifyHttpErrorCategory,
  createBridgeRuntime as experimental_createBridgeRuntime,
  createDeltaVisibilityHelpers as experimental_createDeltaVisibilityHelpers,
  createInstallationAction as experimental_createInstallationAction,
  createStandardBridgeCommandSchema as experimental_createStandardBridgeCommandSchema,
  createStderrTailCollector as experimental_createStderrTailCollector,
  createTtlAsyncCache as experimental_createTtlAsyncCache,
  extractHttpStatusCode as experimental_extractHttpStatusCode,
  firstOutputLine as experimental_firstOutputLine,
  isNewerVersionAvailable as experimental_isNewerVersionAvailable,
  resolveInstallationRun as experimental_resolveInstallationRun,
} from "@omnyo/provider-bridge-protocol/bridge-kit";

export type {
  BoundedLineReaderArgs,
  BridgeCommandDiscriminatedUnion,
  BridgeJsonRpcResponse,
  BridgeRuntime,
  BridgeRuntimeRequestBroker,
  BridgeRuntimeRequestMessage,
  BridgeRuntimeRequestOptions,
  BuildBridgeChildEnvArgs,
  CommonSdkRawEventClassification,
  DecodedBridgeCommandRequest,
  DeltaVisibilityHelperOptions,
  FilterBridgeChildEnvOverridesOptions,
  NpmGlobalPackageProbe,
  BridgeSendError,
  BridgeToolCallRequest,
  BuildInteractiveResponseArgs,
  DecodedInteractiveRequest,
  JsonRpcMessage,
  PreparedProviderCommandDispatch,
  ProviderInboundRequest,
  ProviderPostInitializeRequest,
  ProviderRawEventCoverage,
  ProviderRawEventDescription,
  ProviderRuntimeEvent,
  ProviderVisibilityMetadata,
  StandardBridgeMethod,
  StderrTailCollector,
  StderrTailCollectorOptions,
  TtlAsyncCache,
} from "@omnyo/provider-bridge-protocol/bridge-kit";

/**
 * A bridge that supervises child processes builds their environment with this
 * one allowlist function rather than handing them the daemon's own env
 * (incident rule: ambient env leaks).
 */
export { sanitizeInheritedChildProcessEnv } from "@omnyo/process-utils";

/**
 * Spawns a provider CLI by name the way the daemon does: on Windows it resolves
 * PATH and PATHEXT, runs npm `.cmd` shims, and opens no console window. Use it
 * in place of `node:child_process` `spawn` for a provider executable.
 */
export {
  createProcessStop as experimental_createProcessStop,
  isClosedProcessStdinError as experimental_isClosedProcessStdinError,
  spawnManagedProcess as experimental_spawnManagedProcess,
  spawnPortableProcess as experimental_spawnPortableProcess,
  type ManagedProcess,
} from "@omnyo/process-utils";

/**
 * Ends a child started with `experimental_spawnPortableProcess`. On Windows it
 * terminates the child's whole process tree, because an npm `.cmd` shim makes
 * the child a `cmd.exe` wrapper and Windows delivers no signals; elsewhere it
 * sends `signal` to the child. Use it in place of `child.kill(signal)`.
 */
export { killPortableProcess as experimental_killPortableProcess } from "@omnyo/process-utils";

/**
 * Turns an MCP server's elicitation request into a pending interaction
 * payload, and the user's response into the MCP result: form fields with
 * their constraints, an HTTP(S) URL to open, or a request Omnyo cannot show,
 * which the user can only decline or cancel. Plugin apps render the payload
 * with the component registry's `mcp-elicitation-form`. Experimental: see
 * docs/api_to_audit.md.
 */
export {
  buildMcpElicitationResult as experimental_buildMcpElicitationResult,
  mcpElicitationResponseSchema as experimental_mcpElicitationResponseSchema,
  mcpElicitationSchema as experimental_mcpElicitationSchema,
  normalizeMcpElicitation as experimental_normalizeMcpElicitation,
} from "./internal/mcp-elicitation.js";

export type {
  McpElicitation,
  McpElicitationRequest,
  McpElicitationResponse,
  McpElicitationResult,
  McpFormContent,
} from "./internal/mcp-elicitation.js";

export {
  canonicalMcpUrlElicitationKey as experimental_canonicalMcpUrlElicitationKey,
  createMcpUrlElicitationCoordinator as experimental_createMcpUrlElicitationCoordinator,
} from "./internal/mcp-elicitation-coordinator.js";

export type {
  McpUrlElicitationCoordinator,
  McpUrlElicitationDecision,
  McpUrlElicitationDispatchArgs,
  McpUrlElicitationShortCircuitReason,
} from "./internal/mcp-elicitation-coordinator.js";

// ---------------------------------------------------------------------------
// 4. The domain vocabulary the protocol's payloads reference
// ---------------------------------------------------------------------------

export {
  HIGH_REASONING_EFFORT,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  LOW_REASONING_EFFORT,
  MAX_REASONING_EFFORT,
  MEDIUM_REASONING_EFFORT,
  PLUGIN_INTERACTION_MAX_TITLE_LENGTH,
  ULTRACODE_REASONING_EFFORT,
  USER_QUESTION_MAX_OPTIONS,
  USER_QUESTION_MAX_QUESTIONS,
  XHIGH_REASONING_EFFORT,
  acpNativeReasoningSchema,
  acpPermissionCliSchema,
  acpReasoningCliSchema,
  backgroundTaskItemStatus,
  dynamicToolSchema,
  instructionModeValues,
  approvalInteractionOutcomeSchema,
  isApprovalInteractionOutcome,
  isApprovalPendingInteractionPayload,
  isApprovalPendingInteractionResolution,
  isBackgroundAgentTaskType,
  isSettledBackgroundTaskStatus,
  isStandaloneBuiltinCompactCommand,
  isUserQuestionPendingInteractionPayload,
  isUserQuestionPendingInteractionResolution,
  jsonValueSchema,
  pendingInteractionCommandActionSchema,
  pendingInteractionFileSystemPermissionsSchema,
  pendingInteractionMacOsPermissionsSchema,
  pendingInteractionNetworkPermissionsSchema,
  pendingInteractionRequestedPermissionProfileSchema,
  pendingInteractionResolutionSchema,
  providerInteractionOutcomeSchema,
  userQuestionInteractionOutcomeSchema,
  permissionEscalationValues,
  extensionKindSchema,
  interactionRequestPayloadSchema,
  isExtensionKind,
  providerRawEventSchema,
  providerRecoveryKindSchema,
  providerRecoveryKindValues,
  threadEventItemPresentationSchema,
  threadEventSearchModeSchema,
  reasoningEffortsForLevels,
  reasoningLevelSchema,
  reasoningLevelValues,
  removeCommandMentionsFromPromptInput,
  runtimePermissionScopeValues,
  toPositiveNumber,
} from "@omnyo/domain";

export type {
  ApprovalInteractionOutcome,
  ApprovalPendingInteractionPayload,
  AvailableModel,
  BackgroundTaskStatus,
  BackgroundTaskUsage,
  ClientTurnRequestId,
  DynamicTool,
  ExtensionKind,
  InstructionMode,
  InteractionRequestPayload,
  ProviderInteractionOutcome,
  UserQuestionInteractionOutcome,
  JsonObject,
  JsonValue,
  ModelReasoningEffort,
  ModelServiceTier,
  PendingInteractionApprovalDecision,
  PendingInteractionApprovalSubject,
  PendingInteractionCommandAction,
  PendingInteractionGrantablePermissionProfile,
  PendingInteractionGrantedPermissionProfile,
  PendingInteractionPayload,
  PendingInteractionRequestedPermissionProfile,
  PendingInteractionResolution,
  PendingInteractionUserQuestionQuestion,
  PermissionEscalation,
  PermissionMode,
  PromptInput,
  ProviderErrorCategory,
  ProviderErrorInfo,
  ProviderRawEvent,
  ProviderRateLimitState,
  ProviderRateLimitStatus,
  ProviderRateLimitWindow,
  ProviderRecoveryKind,
  ReasoningLevel,
  RuntimePermissionPolicy,
  RuntimePermissionScope,
  ServiceTier,
  ThreadEventContextWindowUsage,
  ThreadEventItemPresentation,
  ThreadEventItemStatus,
  ThreadEventPlanStep,
  ThreadEventSearchMode,
  ThreadEventTokenUsageBreakdown,
  ThreadEventTurnStatus,
  ThreadEventUserContent,
  UserQuestionPendingInteractionPayload,
  UserQuestionPendingInteractionResolution,
  WorkflowAgentSnapshot,
  WorkflowAgentState,
  WorkflowPhaseSnapshot,
  WorkflowProgressSnapshot,
} from "@omnyo/domain";

export {
  contextSnapshotSchema,
  type ContextSnapshot,
  type ContextCategory,
  type ContextEntry,
} from "@omnyo/domain";
