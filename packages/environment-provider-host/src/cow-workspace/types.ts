import { z } from "zod";

export const COW_SCHEMA_VERSION = 1 as const;

export const COW_IMAGE_METADATA_FILE = ".omnyo-cow-image.json" as const;

export const COW_INSTANCE_METADATA_FILE = ".omnyo-cow-instance.json" as const;

export const COW_SETUP_SATISFIED_FILE =
  ".omnyo-cow-setup-satisfied.json" as const;

export const COW_TREE_STAGING_DIR = ".omnyo-tree-staging" as const;

export const COW_WORKSPACE_SYSTEM_ENTRIES: ReadonlySet<string> = new Set([
  ".fseventsd",
  ".Spotlight-V100",
  ".Trashes",
  ".TemporaryItems",
  ".metadata_never_index",
  ".DocumentRevisions-V100",
  ".VolumeIcon.icns",
  COW_IMAGE_METADATA_FILE,
  COW_INSTANCE_METADATA_FILE,
  COW_SETUP_SATISFIED_FILE,
  COW_TREE_STAGING_DIR,
]);

export const cowBackendKindSchema = z.enum([
  "macos-asif",
  "macos-sparseimage",
  "linux-btrfs",
  "windows-vhdx",
  "conventional",
]);

export type CowBackendKind = z.infer<typeof cowBackendKindSchema>;

export const baseImagePhaseSchema = z.enum([
  "preparing",
  "sealing",
  "sealed",
  "retiring",
  "retired",
  "failed",
]);

export type BaseImagePhase = z.infer<typeof baseImagePhaseSchema>;

export const cowWorkspacePhaseSchema = z.enum([
  "cloning",
  "mounting",
  "registering",
  "ready",
  "unmounted",
  "retiring",
  "retired",
  "failed",
]);

export type CowWorkspacePhase = z.infer<typeof cowWorkspacePhaseSchema>;

export const relocationSummarySchema = z
  .object({
    rewrittenBins: z.number().int().nonnegative(),
    removedStateFiles: z.number().int().nonnegative(),
    normalizedSymlinks: z.number().int().nonnegative(),
    verifiedClean: z.literal(true),
  })
  .strict();

export type RelocationSummary = z.infer<typeof relocationSummarySchema>;

export const imageSealMetadataSchema = z
  .object({
    schemaVersion: z.literal(COW_SCHEMA_VERSION),
    baseId: z.string().min(1),
    repoHash: z.string().regex(/^[0-9a-f]{16,64}$/u),
    generation: z.number().int().positive(),
    repoDirName: z.string().min(1),
    sealedCommit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
    lockfileFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    setupFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    generatedInputsFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    setupScriptSha256: z
      .string()
      .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
      .nullable(),
    setupRanInBase: z.boolean(),
    dependenciesPrepared: z.boolean(),
    presealedIgnoredPaths: z.array(z.string()),
    presealedIgnoredDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
    relocation: relocationSummarySchema.nullable(),
    createdAt: z.string().min(1),
  })
  .strict();

export type ImageSealMetadata = z.infer<typeof imageSealMetadataSchema>;

export const instanceMountMetadataSchema = z
  .object({
    schemaVersion: z.literal(COW_SCHEMA_VERSION),
    instanceId: z.string().min(1),
    baseId: z.string().min(1),
    cowRoot: z.string().min(1),
    imagePath: z.string().min(1),
    backendKind: cowBackendKindSchema,
    worktreePath: z.string().min(1),
    createdAt: z.string().min(1),
  })
  .strict();

export type InstanceMountMetadata = z.infer<typeof instanceMountMetadataSchema>;

export const setupSatisfactionReceiptSchema = z
  .object({
    schemaVersion: z.literal(COW_SCHEMA_VERSION),
    worktreePath: z.string().min(1),
    head: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
    setupScriptSha256: z
      .string()
      .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
      .nullable(),
    lockfileFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    setupFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    generatedInputsFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    baseId: z.string().min(1),
    verifiedAt: z.string().min(1),
  })
  .strict();

export type SetupSatisfactionReceipt = z.infer<
  typeof setupSatisfactionReceiptSchema
>;

export const fileStorageInfoSchema = z
  .object({
    logicalBytes: z.number().int().nonnegative(),
    allocatedBytes: z.number().int().nonnegative(),
    privateBytes: z.number().int().nonnegative(),
    privateBytesSource: z.enum(["apfs-private-size", "allocated-blocks"]),
  })
  .strict();

export type FileStorageInfo = z.infer<typeof fileStorageInfoSchema>;

export const volumeSpaceInfoSchema = z
  .object({
    totalBytes: z.number().int().nonnegative(),
    availableBytes: z.number().int().nonnegative(),
    freeBytes: z.number().int().nonnegative(),
  })
  .strict();

export type VolumeSpaceInfo = z.infer<typeof volumeSpaceInfoSchema>;

export const baseImageManifestSchema = z
  .object({
    schemaVersion: z.literal(COW_SCHEMA_VERSION),
    baseId: z.string().min(1),
    repoHash: z.string().regex(/^[0-9a-f]{16,64}$/u),
    sourcePath: z.string().min(1),
    commonDir: z.string().min(1),
    generation: z.number().int().positive(),
    backendKind: cowBackendKindSchema,
    phase: baseImagePhaseSchema,
    imagePath: z.string().min(1),
    indexPath: z.string().min(1).nullable(),
    repoDirName: z.string().min(1),
    sealedCommit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
    lockfileFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    setupFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    generatedInputsFingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
    setupScriptSha256: z
      .string()
      .regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
      .nullable(),
    setupRanInBase: z.boolean(),
    dependenciesPrepared: z.boolean(),
    presealedIgnoredPaths: z.array(z.string()),
    presealedIgnoredDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
    relocation: relocationSummarySchema.nullable(),
    automaticallyPrepared: z.boolean().optional(),
    virtualSizeBytes: z.number().int().positive(),
    physicalBytes: z.number().int().nonnegative(),
    nodeVersion: z.string().min(1),
    platform: z.string().min(1),
    arch: z.string().min(1),
    stagingMountPoint: z.string().min(1).nullable(),
    stagingDevicePath: z.string().min(1).nullable(),
    stagingWorktreePath: z.string().min(1).nullable(),
    error: z.string().nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();

export type BaseImageManifest = z.infer<typeof baseImageManifestSchema>;

export const currentBasePointerSchema = z
  .object({
    schemaVersion: z.literal(COW_SCHEMA_VERSION),
    baseId: z.string().min(1),
    generation: z.number().int().positive(),
    updatedAt: z.string().min(1),
  })
  .strict();

export type CurrentBasePointer = z.infer<typeof currentBasePointerSchema>;

export const workspaceOwnershipSchema = z
  .object({
    dev: z.string().regex(/^\d+$/u),
    ino: z.string().regex(/^\d+$/u),
    birthtimeNs: z.string().regex(/^-?\d+$/u),
    head: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
    imageDev: z.string().regex(/^\d+$/u).nullable(),
    imageIno: z.string().regex(/^\d+$/u).nullable(),
  })
  .strict();

export type WorkspaceOwnership = z.infer<typeof workspaceOwnershipSchema>;

export const incrementalSyncKindSchema = z.enum([
  "none",
  "source-only",
  "generated-inputs",
  "dependencies",
  "setup-script",
]);

export type IncrementalSyncKind = z.infer<typeof incrementalSyncKindSchema>;

export const incrementalSyncSummarySchema = z
  .object({
    kind: incrementalSyncKindSchema,
    changedFilesCount: z.number().int().nonnegative(),
    appliedCommitDelta: z.boolean(),
    ranDependencySync: z.boolean(),
    ranGenerate: z.boolean(),
  })
  .strict();

export type IncrementalSyncSummary = z.infer<
  typeof incrementalSyncSummarySchema
>;

export const cowWorkspaceInstanceSchema = z
  .object({
    schemaVersion: z.literal(COW_SCHEMA_VERSION),
    instanceId: z.string().min(1),
    baseId: z.string().min(1),
    repoHash: z.string().regex(/^[0-9a-f]{16,64}$/u),
    sourcePath: z.string().min(1),
    commonDir: z.string().min(1),
    backendKind: cowBackendKindSchema,
    phase: cowWorkspacePhaseSchema,
    imagePath: z.string().min(1),
    mountPoint: z.string().min(1),
    worktreePath: z.string().min(1),
    repoDirName: z.string().min(1),
    branchName: z.string().min(1).nullable(),
    baseCommit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
    targetCommit: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u),
    devicePath: z.string().min(1).nullable(),
    volumeDevicePath: z.string().min(1).nullable(),
    volumeUuid: z.string().min(1).nullable(),
    gitDir: z.string().min(1).nullable(),
    presealedIgnoredPaths: z.array(z.string()),
    presealedIgnoredDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
    setupSatisfied: z.boolean(),
    sync: incrementalSyncSummarySchema.nullable(),
    ownership: workspaceOwnershipSchema.nullable(),
    error: z.string().nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();

export type CowWorkspaceInstance = z.infer<typeof cowWorkspaceInstanceSchema>;

export const cowWorkspaceSummarySchema = z
  .object({
    backendKind: cowBackendKindSchema,
    baseId: z.string().min(1),
    instanceId: z.string().min(1),
    privateBytes: z.number().int().nonnegative(),
  })
  .strict();

export type CowWorkspaceSummary = z.infer<typeof cowWorkspaceSummarySchema>;

export interface BackendProbeResult {
  kind: CowBackendKind;
  supported: boolean;
  reason: string;
}

export interface MountInfo {
  mounted: boolean;
  attached: boolean;
  mountPoint: string | null;
  devicePath: string | null;
  volumeDevicePath: string | null;
  volumeUuid: string | null;
  filesystemType: string | null;
}

export interface CorruptManifestRecord {
  path: string;
  error: string;
}

export interface VerifyCowWorkspaceResult {
  ok: boolean;
  instanceId: string;
  worktreePath: string;
  mountPoint: string;
  backendKind: CowBackendKind;
  baseId: string;
  head: string | null;
  mounted: boolean;
  gitRegistered: boolean;
  relocationClean: boolean;
  basePhysicalBytes: number;
  imageStorage: FileStorageInfo;
  backingVolumeSpace: VolumeSpaceInfo;
  mountedVolumeSpace: VolumeSpaceInfo | null;
  issues: string[];
}

export interface RecoverCowWorkspacesResult {
  remounted: string[];
  cleaned: string[];
  retired: string[];
  held: { instanceId: string; phase: CowWorkspacePhase; reason: string }[];
  corruptManifests: CorruptManifestRecord[];
}

export interface CowEngineStatus {
  cowRoot: string;
  selectedBackend: BackendProbeResult;
  backends: BackendProbeResult[];
  basesCount: number;
  instancesCount: number;
  corruptManifests: CorruptManifestRecord[];
  backingVolumeSpace: VolumeSpaceInfo;
}
