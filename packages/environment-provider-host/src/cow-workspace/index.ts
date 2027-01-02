export {
  resolveAutomaticBase,
  type AutomaticBaseRequest,
} from "./automatic.js";

export {
  checkBackingStorageAdmission,
  inspectFilesStorage,
  inspectFileStorage,
  inspectVolumeSpace,
  probeApfsPrivateSizes,
  type ApfsPrivateSizeProbe,
} from "./accounting.js";

export {
  createAllBackends,
  createConventionalBackend,
  createLinuxBtrfsBackend,
  createMacosApfsBackend,
  createWindowsVhdxBackend,
  defaultCommandRunner,
  selectCowBackend,
  type BackendSelectionOptions,
  type BackendSelectionResult,
  type CommandResult,
  type CommandRunner,
  type CowStorageBackend,
} from "./backends/index.js";

export {
  CowWorkspaceEngine,
  readInstanceMountMetadataForWorktree,
  readSetupSatisfactionReceipt,
  reconcileCowWorkspacesOnStartup,
  type CowWorkspaceEngineOptions,
  type ForkWorkspaceArgs,
  type PrepareBaseImageArgs,
  type RetireWorkspaceArgs,
} from "./engine.js";

export {
  classifyCommitDelta,
  computeCommitFingerprints,
  type CommitDeltaClassification,
  type CommitFingerprints,
} from "./fingerprints.js";

export { hasUnpreservedIgnoredFiles } from "./ignored.js";

export {
  asPlistDict,
  getPlistArray,
  getPlistNumber,
  getPlistString,
  isPlistDict,
  parsePlist,
  type PlistDict,
  type PlistValue,
} from "./plist.js";

export {
  auditBaseImageForSecrets,
  findNonRelocatableReferences,
  relocateWorkspaceDependencies,
} from "./relocate.js";

export {
  transitionBaseImageState,
  transitionCowWorkspaceState,
  type BaseImageEvent,
  type CowWorkspaceEvent,
} from "./state-machine.js";

export {
  atomicWriteJson,
  CowWorkspaceStore,
  ensurePrivateDir,
  hashRepoIdentity,
  readJsonFile,
} from "./store.js";

export {
  baseImageManifestSchema,
  baseImagePhaseSchema,
  COW_IMAGE_METADATA_FILE,
  COW_INSTANCE_METADATA_FILE,
  COW_SCHEMA_VERSION,
  COW_SETUP_SATISFIED_FILE,
  COW_TREE_STAGING_DIR,
  COW_WORKSPACE_SYSTEM_ENTRIES,
  cowBackendKindSchema,
  cowWorkspaceInstanceSchema,
  cowWorkspacePhaseSchema,
  cowWorkspaceSummarySchema,
  currentBasePointerSchema,
  fileStorageInfoSchema,
  imageSealMetadataSchema,
  incrementalSyncKindSchema,
  incrementalSyncSummarySchema,
  instanceMountMetadataSchema,
  relocationSummarySchema,
  setupSatisfactionReceiptSchema,
  volumeSpaceInfoSchema,
  workspaceOwnershipSchema,
  type BackendProbeResult,
  type BaseImageManifest,
  type BaseImagePhase,
  type CorruptManifestRecord,
  type CowBackendKind,
  type CowEngineStatus,
  type CowWorkspaceInstance,
  type CowWorkspacePhase,
  type CowWorkspaceSummary,
  type CurrentBasePointer,
  type FileStorageInfo,
  type ImageSealMetadata,
  type IncrementalSyncKind,
  type IncrementalSyncSummary,
  type InstanceMountMetadata,
  type MountInfo,
  type RecoverCowWorkspacesResult,
  type RelocationSummary,
  type SetupSatisfactionReceipt,
  type VerifyCowWorkspaceResult,
  type VolumeSpaceInfo,
  type WorkspaceOwnership,
} from "./types.js";
