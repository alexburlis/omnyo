# Backend API symbol index

Use this index to check backend, host, AI-service, and test imports.
Read the detailed backend references for behavior, fields, and examples.
Read the installed declarations for exact current signatures.

## `@omnyo/plugin-sdk`

- `PLUGIN_CLI_OUTPUT_MAX_BYTES`
- `defineRpcContract`
- `experimental_defineHostEntry`
- `defineCli`
- `cliCommand`
- `PluginCliError`
- `experimental_ALL_THREAD_EVENT_TYPES`
- `experimental_cliJsonOption`
- `experimental_cliOutput`
- `experimental_withCliError`
- `experimental_getHttpHumanActionContext` reads the current
  `ExperimentalHumanActionContext` through `OMNYO_HTTP_HUMAN_ACTION_CONTEXT_KEY`.
  It returns null without a resolver. Recheck after asynchronous work and
  verify approval for the specific action separately.
- `experimental_requirePluginCaller`
- `experimental_guardRpcHandlers`
- `experimental_errorMessage`
- `experimental_isRecord`
- `experimental_displayWidth`
- `experimental_truncateToWidth`
- `experimental_telemetryReportSchema`
- `ExperimentalTelemetryReport`
- `experimental_inboxClassification` — canonical server/app/plugin inbox entry classifier, section keys (`InboxSectionKey`), Needs you triage selector, and snapshot count helpers (`asksWhileWorking`, `section`, `needsYou`, `needsAttention`, `isTriageable`, `selectNeedsYouEntries`, `computeCounts`, `recount`)
- `experimental_pluginPackageJsonSchemaV1` — core's zod schema for a plugin's
  `package.json`; parse unknown package metadata with it before reading its
  `omnyo` declarations. It accepts canonical metadata and the original V1
  fields, and rejects conflicting or malformed metadata and engine
  requirements
- `experimental_AppContext`
- `experimental_AppNavigate`
- `PluginApi`
- `ExperimentalPluginSettingSection` — the title and optional description of a
  settings group, supplied through a descriptor's `experimental_section`.
  Fields with the same title render together after ungrouped fields; repeat
  the same description for every field in that group.
- `CodeOverflowMode`
- `ComposerCustomization`
- `ComposerPlusMenuItem`
- `ComposerSendMenuItem`
- `ComposerRichTextSpec`
- `ComposerDraft`
- `ComposerMention`
- `ComposerInsertPart`
- `ComposerInsertOptions`
- `DiffProps`
- `DiffViewMode`
- `ExperimentalAppPanel`
- `ExperimentalAppPanelSurface`
- `ExperimentalDesktopBrowserAcquireInput`
- `ExperimentalDesktopBrowserCreateInput`
- `ExperimentalDesktopBrowserLease`
- `ExperimentalDesktopBrowserScope`
- `ExperimentalDesktopRendererProfileInput` — host, instance, generation, and duration
- `ExperimentalDesktopRendererProfile` — bounded renderer hotspot sample counts
- `ExperimentalDesktopBrowsersArea`
- `ExperimentalDiffFileContent`
- `ExperimentalDiffFullFileContents`
- `ExperimentalFileLinkProps`
- `ExperimentalFileLocation`
- `ExperimentalFileOpenOptions`
- `ExperimentalFixedTabTargetContract`
- `ExperimentalFixedTabTargetState`
- `ExperimentalHostCallOptions`
- `ExperimentalHostClient`
- `ExperimentalHostEntry`
- `ExperimentalHostPaths`
- `ExperimentalHostRpcContext`
- `ExperimentalHostRpcHandlers`
- `ExperimentalHostSignalContract`
- `ExperimentalHostSignalEvent`
- `ExperimentalHostSignals`
- `ExperimentalHostWatchChange`
- `ExperimentalHostWatchChangeType`
- `ExperimentalHostWatchEvent`
- `ExperimentalHostWatchListener`
- `ExperimentalHostWatchOptions`
- `ExperimentalHostWatchSubscription`
- `ExperimentalHostWorkerLease`
- `ExperimentalImagePreviewProps` — host raster lightbox props; see the
  frontend API index for authenticated object URL ownership
- `ExperimentalLiveFileTarget`
- `ExperimentalOpenFixedTabOptions`
- `ExperimentalPermissionModePickerProps`
- `ExperimentalPluginFixedTabReference`
- `ExperimentalPluginRpcCaller`
- `ExperimentalPluginRpcHandlerContext`
- `ExperimentalPluginRpcHandlersWithContext`
- `ExperimentalPluginErrorReport`
- `ExperimentalPluginWebSocket`
- `ExperimentalPluginWebSocketContext`
- `ExperimentalPluginWebSocketHandler`
- `ExperimentalPluginWebSocketHandlers`
- `ExperimentalProviderModelPickerProps`
- `ExperimentalProviderModelPickerRouting`
- `ExperimentalProviderModelPickerValue`
- `ExperimentalProjectIconProps` — decorative project mark props; see the
  frontend API index
- `ExperimentalThreadBootstrapData` — the shared conversation plugin-read
  result union; see the frontend API index for freshness semantics
- `ExperimentalImageComposerDraft`
- `ExperimentalImageComposerProps`
- `ExperimentalVoiceInputTextareaProps`
- `JsonValue`
- `ReadonlyJsonValue` — deep-readonly JSON, e.g. `context.pluginMetadata` values
- `MarkdownProps`
- `NewThreadComposerProps`
- `NewThreadRequest`
- `MessageDispatchHookContext`
- `MessageDispatchHookDecision`
- `PluginDispatchAttemptKind`
- `PluginDispatchEnvironmentIntent`
- `PluginDispatchExecution`
- `PluginDispatchExecutionSources`
- `PluginEnvironments` — `api.experimental_environments`: `register` +
  `recheck` (see backend-events.md, environment providers)
- `PluginServerAccess` — `api.experimental_serverAccess.register`
- `InvestigationApi` — Core limits `api.experimental_investigations` to the verified Automations, Tasks and Workspace GitHub plugins. `InvestigationOwner` binds private or Work attempts to the assignment. `InvestigationIssuer` verifies the selected `InvestigationCheck` against its `InvestigationWatch`. Core checks `InvestigationAccess` and the interactive owner before accepting an `InvestigationAction` and returning a private `InvestigationView`. Owners append `investigationMigration` to their stores. The `investigationView` schema validates the response. Automations applies `investigationCallbackMigration` and checks access again before showing an `InvestigationUpdate` in the private home.
- `RuleWatch` lists check streams, completed attempts and whether coverage is complete. `InvestigationRule` ties an approved event to its owner, watch, head, check, expiry and optional file and test. Use `InvestigationApi.runEvent` with the original request ID and `lookup` set to `true` to recover a `RuleResult`. An unknown outcome keeps the request on hold.
- `BotSubmissionApi` — Core reserves `api.experimental_botSubmissions` for verified Automations callers. Private Ask uses the protected, included route. Unverified routes stay closed. `lookupReceipt` checks the caller and original intent.
- `api.experimental_agentAutomations` lets the verified bundled Automations plugin bind a scheduled agent run to its accepted turn and reviewed definition. Only the coordinator can grant machine access.
- `api.experimental_botRuns` lets the owner inspect usage and request a pause in Automations. A stop request stays pending until the host confirms it.
- `ProtectedPoolRoute` — Account Pooler checks `api.experimental_botRoute` for the authenticated session before routing and sending a model request. A hold prevents forwarding.
- `api.experimental_nativeExclusions` supplies Chat Importer with the current reader's exclusions for a specific host. An unavailable check blocks discovery and import.
- Core derives the read-only `PluginAgentToolContext.protectionScope` from the invoking thread. Ordinary threads receive `null`. Plugins cannot use this field to grant access.
- `TeamFactHead`, `TeamFact`, `TeamFactChange` and `TeamFacts` support explicit member knowledge through the verified Memory owner. Only a selected fact reaches a question.
- `TeamQuestionSlot` binds a public room question to one future review. `TeamSlotOwner` uses the existing Automations clock and receipt store.
- `TeamBotOwner` supplies assignments and grants through `api.experimental_team.registerBotOwner` in verified Automations only.
- `TeamBotRuntime` is available only to the trusted Team Chat instance through
  `api.experimental_team.bots`. Its `TeamBotRooms` binding verifies membership
  and selected messages. Use the member's current `membershipGeneration`,
  including zero, and the `TeamBotRoom` join epoch.
- `TeamBotScope` binds a member and optional room to a `TeamBotAssignment`,
  allowed operations, context and expiry. A `TeamBotGrant` records that scope
  and its revision. A `TeamBotWithdrawal` fences the affected grants.
- `TeamBotRequest` carries the authorized question and optional selected excerpt.
  `TeamBotResult` returns the current state or a revisioned private answer.
- `ExperimentalPluginTeamApi` — `api.experimental_team`: `listMembers` returns active synced workspace team members
- `WorkPublicationSources` lets the active Tasks plugin review a `WorkPublicationTarget`.
  Automations provides active project profiles. Workspace GitHub verifies selected
  check attempts and provides only public links. These reads cannot launch a worker.
- `WorkAssignmentCore` is available only to the active Tasks plugin through
  `api.experimental_team.workAssignments`. It validates each `WorkAttemptBinding`
  before binding a thread and again before an action. A `WorkTransfer` identifies
  the task, generation and transfer being reserved, fenced or activated.
  Before closing a linked task, Tasks calls `reviewHolds` to check for open
  questions, approvals and waits. Shared Work details omit private thread IDs.
- Workspace GitHub needs a separate `github.reviews.read` grant for review
  comments. `reviewWorkers` offers only eligible read-only workers for the
  watched commit. `reviewWork` checks the current assignment. For a private
  watch without a linked task, `reviewDeployment` checks the source revision
  and verified merge before returning deployment evidence.
- `ExperimentalPluginTeamMember` — `{ userId, githubLogin, displayName, handle, avatarUrl, role }` row returned by `api.experimental_team.listMembers`
- `PrivateWorkers` connects the active Automations worker registry to Workflows
  and Side Chat through `api.experimental_botSources.workers`. Side Chat uses
  `PrivateSelectionCore` to submit the exact reviewed span or look up its receipt.
- `WorkerReader` identifies the authenticated caller. A `WorkerScope` pins the
  project, origin and `WorkerAssignment`. `WorkerCore` checks the
  `ReviewedWorkerStep` and `WorkerReview` before accepting a `WorkerRequest`.
- `WorkerLookup` distinguishes an absent request from an uncertain outcome.
  Reuse the original `WorkerReceipt` and its pending `WorkerWait` on retries.
- `BotSourceDirectory` — `api.experimental_botSources` lets an eligible source
  plugin register one `BotSourceAdapter` for scoped reads. The current Automations
  owner can inspect a `BotSourceRegistration`, check the grant session and
  register a `BotSourceReader`. Only the active issuer can request its own read.
  The bundled Memory issuer uses `knowledge` for current assignments, protected
  thread identity and exact message selections. Automations supplies assignment
  revisions and creation consent through `registerReader`. Core checks project access
  on each read. Memory registers private recall and verified checks through
  `knowledge.registerPrivateRecall`. Each turn uses the active registration.
  Workspace GitHub uses `githubWatch` to list and recheck private pull request
  grants. Each refresh still needs a scoped read. A watch cannot start a worker.
- `BotEvidenceOwner` checks the current assignment and authorized sources for a private suggestion. `WorkEvidenceOwner` verifies a Work reference in the same scope and checks whether Work already accepted the decision.
- `BotSourceScope` identifies the assignment, audience, account, resource,
  operation and rule. Return `BotSourceEvidence` with the connection status
  and expiry. Keep credentials and read results in the source plugin.
- `BotSourceCall` binds a read to a reviewed grant and connection revision.
  Recheck access and call `authorize` at the read boundary. Deduplicate by
  `operationKey` across restarts. Reconcile an interrupted read before retrying.
- `PluginEventSources` — `api.experimental_eventSources.register` (see
  backend-event-sources.md)
- `PluginEventSourceDeclaration` — family, label, key format, examples,
  approval, validate, describe, poll and proof
- `PluginEventSourcePoll` — `everyMs` and the batched `check(targets, context)`
- `PluginEventSourceContext` — the abort signal passed to `check` and `proof`
- `PluginEventSourceFiring` — `{ target, result }` for a target that fired
- `PluginEventSourceProblem` — `{ target, problem }` for a target the source
  cannot check
- `ServerAccessProviderDeclaration`
- `ServerAccessGrant`
- `PluginMachineProviderResource` — non-null JSON persisted by machine checkpoints and lifecycle results
- `PluginMachines` — `api.experimental_machines.register` and bootstrap helper (see backend-machines.md)
- `MachineExecutorRequest` — argv, timeout, signal, optional private stdin
- `MachineExecutor` — transport exec
- `MachineBootstrapRequest` — durable key, optional executor and access selection, report, signal
- `MachineBootstrapApi` — bootstrap
- `PluginMachineProviderDeclaration`
- `PluginMachineValidateDecision`
- `PluginEnvironmentProviderDeclaration`
- `PluginEnvironmentProviderRequirements` — `requires`, e.g.
  `{ gitCheckout: true }`; also `projectCheckout`, `gitRemote` and `projectless`.
  Anything else comes through the declaration's `inputs` validator
- `PluginEnvironmentValidateDecision` — `{ action: "accept" }` or
  `{ action: "refuse", message }`, the message being the caller's error
- `PluginDispatchInput`
- `PluginHookHandler`
- `PluginHookName`
- `PluginHookSignatures`
- `PluginHooks`
- `PluginTurnFailedEvent`
- `ComposerSubmitOptions`
- `ComposerSelection`
- `PluginAgentConfiguration`
- `PluginAgentConfigurationContext`
- `PluginAgentToolContentPart`
- `PluginAgentToolContext`
- `PluginAgentToolRegistrationBase`
- `PluginAgentToolResult`
- `PluginAgentToolSelection`
- `PluginAgents`
- `PluginAiCompleteOptions`
- `PluginAiPrepareOptions`
- `PluginAiServiceDeclaration`
- `PluginAiServiceStatus`
- `PluginAiServices`
- `PluginAiTranscribeOptions`
- `PluginAppBuilder`
- `PluginAppComposer`
- `PluginAppContentScripts`
- `PluginAppDefinition`
- `PluginAppSetup`
- `PluginAppSlots`
- `PluginBackground`
- `PluginSdk` — `api.sdk`; thread plugin metadata calls default `pluginId`
  (see backend-sdk.md)
- `PluginCli`
- `PluginCliBooleanOption`
- `PluginCliCommand`
- `PluginCliCommandInfo`
- `PluginCliConstraint`
- `PluginCliContext`
- `PluginCliDurationOption`
- `PluginCliDurationUnit`
- `PluginCliEnumOption`
- `PluginCliErrorCode`
- `PluginCliExecutionResult`
- `PluginCliIntegerOption`
- `PluginCliOption`
- `PluginCliOptionValues`
- `PluginCliOutputLimitError`
- `PluginCliPositional`
- `PluginCliPositionalValues`
- `PluginCliRegistration`
- `PluginCliResult`
- `PluginCliRunInput`
- `PluginCliSpec`
- `PluginCliStringOption`
- `PluginCodeThemeData`
- `PluginCodeThemeState`
- `PluginCodeThemeTokenRule`
- `ExperimentalClipboardContent`
- `PluginAppCommands`
- `PluginCommandContext`
- `PluginCommandShortcut`
- `PluginCommandRegistration`
- `ExperimentalComposerCommandRegistration`
- `PluginComposerApi`
- `PluginComposerMention`
- `PluginComposerScope`
- `PluginComposerTextEffect`
- `PluginComposerThreadRowStatus`
- `PluginContentScriptContext`
- `PluginContentScriptDisposer`
- `PluginContentScriptRegistration`
- `PluginDiffRendererProps`
- `PluginDiffRendererRegistration`
- `PluginEvents`
- `PluginFileOpenerProps`
- `PluginFileOpenerRegistration`
- `PluginFileOpenerSource`
- `PluginFixedTabDeclaration`
- `PluginFixedTabRegistration`
- `PluginHomepageSectionProps`
- `PluginHomepageSectionRegistration`
- `PluginHosts`
- `PluginHttp`
- `PluginHttpAuthMode`
- `PluginHttpHandler`
- `PluginHttpRouteAuthMode`
- `PluginWebSocketAuthMode`
- `PluginRealtimePublishOptions`
- `ExperimentalPluginRpcCallerUser`
- `experimental_getHttpCallerUser`
- `OMNYO_HTTP_CALLER_USER_CONTEXT_KEY`
- `ExperimentalPluginCallerSurface` — the caller surface: `"app"`, `"cli"`,
  `"agent"`, or `"plugin"`; available as `callerSurface` in RPC handler context.
- `experimental_getHttpCallerSurface(context)` — reads the HTTP caller surface
  from the host-populated context; returns `"cli"` if the value is missing or
  unrecognized.
- `OMNYO_HTTP_CALLER_SURFACE_CONTEXT_KEY` — the HTTP context key used by
  `experimental_getHttpCallerSurface`, with the value `"omnyoPluginCallerSurface"`.
- `ExperimentalPluginNavPanelBadge`
- `ExperimentalPluginNavPanelSidebarProps`
- `ExperimentalPluginPaletteItem`
- `ExperimentalPluginPaletteProviderRegistration`
- `PluginInteractionCancelReason`
- `PluginInteractionDescription`
- `PluginInteractionRequest`
- `PluginInteractionResult`
- `PluginKvStorage`
- `PluginLogger`
- `PluginMentionItem`
- `ExperimentalPluginMentionImage`
- `PluginMentionProviderRegistration`
- `PluginMentionSearchContext`
- `PluginMentionTrigger`
- `PluginMessageActionContext`
- `PluginMessageActionRegistration`
- `PluginMessageDirectiveMessage`
- `PluginMessageDirectiveOpenWorkspaceFile`
- `PluginMessageDirectiveProps`
- `ExperimentalCodeFenceRendererProps`
- `PluginMessageDirectiveRegistration`
- `ExperimentalCodeFenceRendererRegistration`
- `ExperimentalCodeFenceStatus`
- `PluginNavPanelProps`
- `PluginNavPanelRegistration`
- `PluginNewThreadPanelActionContext`
- `PluginNewThreadPanelActionRegistration`
- `PluginNewThreadPanelProps`
- `PluginPanelActionOpenOptions`
- `PluginPendingInteractionProps`
- `PluginPendingInteractionRegistration`
- `PluginPendingInteractionView`
- `PluginProviderCapabilities`
- `PluginProviderCompletedTurnDisplay`
- `PluginProviderComposerAction`
- `PluginProviderDeclaration`
- `ExperimentalPluginProviderEnvContext`
- `ExperimentalPluginProviderEnvEntry`
- `ExperimentalPluginProviderEnvHealthContext`
- `ExperimentalPluginProviderEnvHealth`
- `ExperimentalPluginProviderModelNoticeContext`
- `ExperimentalPluginProviderModelNotice`
- `PluginProviderExtensionKindDeclaration`
- `PluginProviderFallbackModel`
- `PluginProviderIconRegistration`
- `PluginProviderMaintenance`
- `PluginProviderModelCatalogScope`
- `PluginProviderNativeRootEntry`
- `PluginProviderNativeRoots`
- `PluginProviderOptionDescriptor`
- `PluginProviderOptionsContext`
- `PluginProviderPermissionMode`
- `PluginProviderReasoningLevel`
- `PluginProviderStrings`
- `PluginProviders`
- `PluginProvidersState`
- `PluginRealtime`
- `PluginRealtimeConnectionState`
- `PluginRowLabels`
- `PluginRowPresentation`
- `PluginRpc`
- `PluginRpcCallArgs`
- `PluginRpcClient`
- `PluginRpcContract`
- `PluginRpcError`
- `PluginRpcErrorCode`
- `PluginRpcHandlers`
- `PluginRpcIssuePathSegment`
- `PluginRpcMethodContract`
- `PluginRpcResult`
- `PluginRpcValidationIssue`
- `PluginSdkApp`
- `PluginSecrets` — `api.experimental_secrets`: vault-sealed string values by
  `/`-separated name (see backend-foundation.md)
- `PluginServerApi`
- `PluginSettingDescriptor`
- `PluginSettingDescriptors`
- `PluginSettingValue`
- `PluginSettings`
- `PluginSettingsHandle`
- `PluginSettingsSectionProps`
- `PluginSettingsSectionRegistration`
- `PluginSettingsState`
- `PluginSettingsValues`
- `PluginSharedPortTunnelIdentity`
- `PluginSidebarFooterActionContext`
- `PluginSidebarFooterActionProps`
- `PluginSidebarFooterActionRegistration`
- `PluginSidebarProject`
- `PluginSidebarPullRequest`
- `PluginSidebarSplitPane`
- `PluginSidebarThread`
- `PluginSidebarThreadActivity`
- `PluginSidebarThreadIndicator`
- `PluginSidebarThreadSplit`
- `PluginSidebarThreadsState`
- `PluginSourceCodeRendererProps`
- `PluginSourceCodeRendererRegistration`
- `PluginStatusApi`
- `PluginStorage`
- `PluginTargetedPanelActionOpenOptions`
- `PluginThreadEventHandler`
- `PluginThreadEventName`
- `PluginThreadEventPayloads`
- `PluginThreadHeaderActionProps`
- `PluginThreadHeaderActionRegistration`
- `ExperimentalThreadInspectorState`
- `ExperimentalThreadInfoSectionRegistration`
- `PluginThreadListProps`
- `PluginThreadListRegistration`
- `PluginThreadPanelActionContext`
- `PluginThreadPanelActionRegistration`
- `PluginThreadPanelProps`
- `PluginThreadViewProps`
- `PluginThreadViewRegistration`
- `PluginTimelineRendererProps`
- `PluginTimelineRendererRegistration`
- `PluginTimelineRendererRow`
- `PluginTimelineRowPresentation`
- `PluginTimelineRowStatus`
- `PluginUi`
- `SourceCodeLineRange`
- `SourceCodeProps`
- `StandardSchemaV1`
- `StandardSchemaV1InferInput`
- `StandardSchemaV1InferOutput`
- `StandardSchemaV1Issue`
- `StandardSchemaV1Result`
- `ThreadChatMessageAction`
- `ThreadChatMessageReference`
- `ThreadChatProps`
- `UrlLinkProps`

## Caller and view context

- `experimental_getHttpHumanActionContext` reads the request's `ExperimentalHumanActionContext` using `OMNYO_HTTP_HUMAN_ACTION_CONTEXT_KEY`.
- `experimental_useViewStateSlot` returns an `ExperimentalViewStateSlot` for the current plugin view. `experimental_useWindowOpenItems` returns `ExperimentalWindowOpenItems` for the current window.
- `ExperimentalAppOpenIntent` describes what to open. `ExperimentalPageBreadcrumb` describes a link in page navigation.
- `ExperimentalProjectSidebarRowState` and `ExperimentalProjectSidebarSummaryBadge` describe the project sidebar row and its summary.
- `PluginRequestError` carries a request error ID and reason.

## MCP elicitation

- `experimental_createMcpUrlElicitationCoordinator` creates a `McpUrlElicitationCoordinator`. Use `experimental_canonicalMcpUrlElicitationKey` for request identity. `McpUrlElicitationDispatchArgs`, `McpUrlElicitationDecision` and `McpUrlElicitationShortCircuitReason` describe dispatch, the decision and why a request stopped early.

- `McpFormField`, `McpFormContent`, and `McpFormValidation` describe form
  fields, submitted answers, and validation results.
- `McpElicitationResponse` describes the answer supplied by the user.
- Provider bridges can use `experimental_mcpElicitationSchema` and
  `experimental_mcpElicitationResponseSchema` to validate the request and
  response, `experimental_normalizeMcpElicitation` to normalize an incoming
  `McpElicitationRequest`, and `experimental_buildMcpElicitationResult` to
  produce the outgoing `McpElicitationResult`.

## `@omnyo/plugin-sdk/environment-provider`

- `PluginEnvironmentProviderAvailabilityContext` and
  `PluginEnvironmentProviderAvailability` — context and result for a
  declaration's optional `availability` method
- `PluginEnvironmentProviderDefinition` — idempotent long-running `create`
  and `remove`, plus optional `validate`, `availability`,
  `restore`, `inputs` and policy
- `PluginEnvironmentProviderInputsSchema` — the `inputs` type parameter:
  a Standard Schema v1 validator (a zod schema is one), or `undefined` for
  `inputs: null` in `create`
- `PluginEnvironmentProviderPolicy` — `retireGraceMs`, `pathKeys`
- `PluginEnvironmentProviderValidateContext` — the `validate` context
  typed from `requires` and `inputs`, like the create context
- `PluginEnvironmentProviderCreateContext` — facts for a fresh environment,
  including the `suggestedBranchName` core would use
- `PluginEnvironmentProviderRestoreContext` — `restore`'s
  context: the creation inputs plus `previous.environment` and its private
  `previous.resource`
- `PluginEnvironmentProviderCreateResult` — `created` names the path and may
  carry the private, 16 KiB-capped JSON `resource`; the selected machine owns
  the host identity
- `PluginEnvironmentProviderProgress` — durable `step` and `log` updates
- `PluginEnvironmentProviderRemoveContext` — includes the private
  `resource` returned by the launch that made the environment
- `PluginEnvironmentProviderRemoveResult`

## `@omnyo/plugin-sdk/machine-provider`

- `PluginMachineProviderDefinition` — id, display, description, icon, inputs,
  availability, validation, create, optional paired suspend/resume,
  `ephemeral` automatic retirement policy, and remove
- `PluginMachineProviderInputsSchema`
- `PluginMachineProviderAvailability`
- `PluginMachineProviderValidateContext`
- `PluginMachineProviderCreateContext` — async `checkpoint(resource)` after
  preparing enrollment and allocating, before bootstrap; never bundle credentials
- `PluginMachineProviderCreateResult`
- `PluginMachineProviderLifecycleContext` — shared create, suspend and resume
  context with a durable `checkpoint` resource callback
- `PluginMachineProviderProgress`
- `PluginMachineProviderResourceResult`
- `PluginMachineProviderRemoveResult`

## `@omnyo/plugin-sdk/host`

- `experimental_assertStorageAdmission` checks directory capacity before allocation;
  `ExperimentalStorageAdmissionRequest` and `ExperimentalStorageAdmission` describe it.
- `experimental_inspectDirectoryProcesses` checks whether a directory is idle;
  `ExperimentalDirectoryProcessInspector` returns `ExperimentalDirectoryProcessInspection`
  with `idle`, `busy`, or `unknown` status. Unknown is not safe for cleanup.
- `experimental_inspectProcessPrivateTemps` inspects process-owned temporary files;
  `ExperimentalProcessPrivateTempInspectOptions` bounds the inspection.
- `experimental_recoverProcessPrivateTemps` uses
  `ExperimentalProcessPrivateTempRecoveryOptions` to bound recovery by time, count,
  and bytes. Both return `ExperimentalProcessPrivateTempInspection` entries.
- `experimental_defineHostEntry`
- `experimental_filterResolvedNativeRoots`
- `experimental_killProcessesWithCwdUnder` — reap processes whose cwd is under
  any of the given directories, before removing them; one process listing per
  call
- `experimental_nativeRootsHostContract`
- `experimental_privateAskHostContract` binds a private Codex turn to its reviewed request, deadline and verified directory. The host returns a tool-free request for Core to check before sending through Account Pooler.
- `experimental_launchBotAttempt` checks the host and directory fence before starting a protected worker. Pass the caller's abort signal and await the worker's exit before releasing its workspace.
- `experimental_investigationHostContract` checks a project source and head, prepares an isolated checkout and applies a reviewed local edit. It returns patch and test evidence without publishing.
- `experimental_privateWorkspaceHostContract` uses a `ProtectedDirectoryKey` to bind a private directory to its host, workspace, project, assignment, generation, audience and operation. `protectedEmpty` returns a `ProtectedDirectory` with the verified path and identity. Pass that result to `retireProtectedEmpty`, which checks ownership and refuses to remove a changed or nonempty directory.
- `experimental_nativeRootsResolveInputSchema`
- `experimental_nativeRootsResolveOutputSchema`
- `experimental_readProcessIdentity` — a PID's command line and start time,
  to confirm it is still the process you recorded before signalling it
- `experimental_resolveClaudePluginRoots`
- `experimental_resolveVendorPluginRoots`
- `experimental_runVcsProcess`
- `experimental_sanitizeInheritedChildProcessEnv`
- `experimental_spawnPortableOutputProcess`
- `ExperimentalClaudePluginRoots`
- `ExperimentalClaudePluginRootsArgs`
- `ExperimentalDroppedNativeRoot`
- `ExperimentalFilteredNativeRoots`
- `ExperimentalHostEntry`
- `ExperimentalHostPaths`
- `ExperimentalHostRpcContext`
- `ExperimentalHostRpcHandlers`
- `ExperimentalHostSignalContract`
- `ExperimentalHostSignals`
- `ExperimentalHostWatchChange`
- `ExperimentalHostWatchChangeType`
- `ExperimentalHostWatchEvent`
- `ExperimentalHostWatchListener`
- `ExperimentalHostWatchOptions`
- `ExperimentalHostWatchSubscription`
- `ExperimentalHostWorkerLease`
- `ExperimentalNativeRootsHostContract`
- `ExperimentalNativeRootsResolveAnswer`
- `ExperimentalNativeRootsResolveInput`
- `ExperimentalNativeRootsResolveOutput`
- `ExperimentalProcessIdentity`
- `ExperimentalQuestionFormHost`
- `ExperimentalQuestionShortcut`
- `ExperimentalSanitizeInheritedChildProcessEnvArgs`
- `ExperimentalVcsProcessOptions`
- `ExperimentalVcsProcessPriority`
- `ExperimentalVendorPlugin`
- `ExperimentalVendorPluginRoots`
- `ExperimentalVendorPluginRootsArgs`

## `@omnyo/plugin-sdk/testing`

- `ExperimentalFakeWebSocketRouteRecord`
- `ExperimentalFakeWebSocketSession`
- `PluginContextStaleError`
- `createFakePluginHost`
- `createFakeSdk`
- `experimental_scanPublicSdkOnly`
- `experimental_threadIndicatorCases` — shared `{ name, state, expected }`
  contract cases for core, SDK and replacement-list status tests; pair them
  with `experimental_threadIndicators.resolve(state)` from the app entrypoint
- Fixtures: `makeHostResponse`, `makeEnvironmentResponse`, `makeProjectResponse`, `makePendingInteraction`, `makeAttentionQuestion`, `makeMessageDispatchHookContext`, `makePluginAgentConfigurationContext`, `makeQueueEntry`, `makeThreadIdleEvent`, `makeThreadResponse`, `makeTurnFailedEvent`
- Helpers: `createCleanupStack`, `createDeferred`, `createMemoryKv`, `createTempDirTracker`, `withStubbedStorage`, `CleanupStack`, `Deferred`, `TempDirTracker`
- Fake & scan types: `CreateFakePluginHostOptions`, `FakeAgentToolRecord`, `FakeCliRecord`, `FakeErrorReport`, `FakeHttpRouteRecord`, `FakeLogEntry`, `FakeLogLevel`, `FakeMentionProviderRecord`, `FakePluginBehaviorDrivers`, `ExperimentalFakeHostRpcCall`, `FakePluginHarness`, `FakePluginHost`, `FakePluginInspectionState`, `FakePluginLifecycleControls`, `FakePluginRegistrations`, `FakeRealtimeSignal`, `FakeScheduleRecord`, `FakeSdkCall`, `FakeSdkHarness`, `FakeSdkOverrides`, `FakeServiceRecord`, `PublicSdkOnlyScan`, `PublicSdkOnlyScanOptions`, `PublicSdkOnlyViolation`

## `@omnyo/plugin-sdk/testing/host`

- `experimental_createHostEntryHarness`
- `ExperimentalCreateHostEntryHarnessOptions`
- `ExperimentalHostEntryHarness`
- `ExperimentalHostHarnessSignal`
