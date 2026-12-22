# Provider, host and testing exports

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
